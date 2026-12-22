// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title UniPredMarkets — campus prediction markets on Elysium (Kinetiq Hyperliquid L2)
/// @notice Constant-product AMM mirroring UniPred's live Supabase engine
///         (supabase/migrations/0025_house_liquidity.sql + lib/amm.ts):
///         - market seeded 50/50 with house liquidity (complete sets)
///         - P(YES) = poolNo / (poolYes + poolNo)
///         - buying mints complete sets, swaps through x*y=k, pays out shares
///         - selling (cash out) reverses it at the live price
///         - one winning share pays exactly 1 USDC (shares and USDC both 6dp)
/// Phase 1 is Elysium TESTNET (chain 99801) with MockUSDC. No real funds.
interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function decimals() external view returns (uint8);
}

contract UniPredMarkets {
    enum Side { YES, NO }

    struct Market {
        string question;
        uint64 closesAt;
        uint256 poolYes;      // YES shares held by the AMM (6dp)
        uint256 poolNo;       // NO shares held by the AMM (6dp)
        uint256 collateral;   // USDC backing this market (6dp)
        uint256 totalYes;     // YES shares held by users
        uint256 totalNo;      // NO shares held by users
        uint256 volume;       // gross USDC traded
        bool resolved;
        Side outcome;
        bool exists;
    }

    IERC20 public immutable usdc;
    address public owner;
    address public feeRecipient;
    uint256 public feeBps; // e.g. 100 = 1%
    uint256 public marketCount;
    uint256 private _lock = 1;

    mapping(uint256 => Market) public markets;
    // marketId => user => shares
    mapping(uint256 => mapping(address => uint256)) public yesShares;
    mapping(uint256 => mapping(address => uint256)) public noShares;

    event MarketCreated(uint256 indexed id, string question, uint64 closesAt, uint256 seed);
    event Bought(uint256 indexed id, address indexed user, Side side, uint256 amount, uint256 fee, uint256 shares, uint256 priceYesBps);
    event Sold(uint256 indexed id, address indexed user, Side side, uint256 shares, uint256 gross, uint256 fee, uint256 net, uint256 priceYesBps);
    event Resolved(uint256 indexed id, Side outcome);
    event Claimed(uint256 indexed id, address indexed user, uint256 payout);
    event ResidualWithdrawn(uint256 indexed id, address indexed to, uint256 amount);
    event FeeUpdated(uint256 feeBps, address feeRecipient);
    event OwnerUpdated(address owner);

    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }
    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2; _; _lock = 1;
    }

    constructor(address _usdc, uint256 _feeBps) {
        require(_usdc != address(0), "usdc zero");
        require(_feeBps <= 500, "fee too high");
        require(IERC20(_usdc).decimals() == 6, "usdc must be 6dp");
        usdc = IERC20(_usdc);
        owner = msg.sender;
        feeRecipient = msg.sender;
        feeBps = _feeBps;
    }

    function setFee(uint256 _feeBps, address _feeRecipient) external onlyOwner {
        require(_feeBps <= 500, "fee too high");
        require(_feeRecipient != address(0), "recipient zero");
        feeBps = _feeBps; feeRecipient = _feeRecipient;
        emit FeeUpdated(_feeBps, _feeRecipient);
    }

    function setOwner(address _owner) external onlyOwner {
        require(_owner != address(0), "owner zero");
        owner = _owner; emit OwnerUpdated(_owner);
    }

    /// @notice Create a market seeded 50/50. Seed USDC is pulled from the owner
    ///         and mints `seed` complete sets into the pools, so price starts 50%.
    function createMarket(string calldata question, uint64 closesAt, uint256 seed)
        external onlyOwner nonReentrant returns (uint256 id)
    {
        require(bytes(question).length > 0 && bytes(question).length <= 280, "bad question");
        require(closesAt > block.timestamp, "closes in past");
        require(seed >= 1e6, "seed at least 1 USDC");
        require(usdc.transferFrom(msg.sender, address(this), seed), "seed transfer failed");
        id = ++marketCount;
        Market storage m = markets[id];
        m.question = question;
        m.closesAt = closesAt;
        m.poolYes = seed;
        m.poolNo = seed;
        m.collateral = seed;
        m.exists = true;
        emit MarketCreated(id, question, closesAt, seed);
    }

    function priceYesBps(uint256 id) public view returns (uint256) {
        Market storage m = markets[id];
        require(m.exists, "no market");
        return (m.poolNo * 10_000) / (m.poolYes + m.poolNo);
    }

    function quoteBuy(uint256 id, Side side, uint256 amount)
        public view returns (uint256 shares, uint256 fee)
    {
        Market storage m = markets[id];
        require(m.exists, "no market");
        fee = (amount * feeBps) / 10_000;
        uint256 sets = amount - fee;
        uint256 k = m.poolYes * m.poolNo;
        if (side == Side.YES) {
            uint256 newNo = m.poolNo + sets;
            shares = m.poolYes + sets - (k / newNo);
        } else {
            uint256 newYes = m.poolYes + sets;
            shares = m.poolNo + sets - (k / newYes);
        }
    }

    function quoteSell(uint256 id, Side side, uint256 shares)
        public view returns (uint256 gross, uint256 fee, uint256 net)
    {
        Market storage m = markets[id];
        require(m.exists, "no market");
        uint256 own = side == Side.YES ? m.poolYes : m.poolNo;
        uint256 other = side == Side.YES ? m.poolNo : m.poolYes;
        // Solve (own + s - a)(other - a) = own*other for a (complete sets burned).
        uint256 b = own + shares + other;
        uint256 c = shares * other;
        uint256 sets = (2 * c) / (b + _sqrt(b * b - 4 * c));
        gross = sets;
        fee = (gross * feeBps) / 10_000;
        net = gross - fee;
    }

    function buy(uint256 id, Side side, uint256 amount, uint256 minShares)
        external nonReentrant returns (uint256 shares)
    {
        Market storage m = markets[id];
        require(m.exists && !m.resolved, "not open");
        require(block.timestamp < m.closesAt, "trading closed");
        require(amount >= 10_000, "min 0.01 USDC");
        uint256 fee;
        (shares, fee) = quoteBuy(id, side, amount);
        require(shares > 0 && shares >= minShares, "slippage");
        require(usdc.transferFrom(msg.sender, address(this), amount), "pay failed");
        if (fee > 0) require(usdc.transfer(feeRecipient, fee), "fee failed");

        uint256 sets = amount - fee;
        uint256 k = m.poolYes * m.poolNo;
        if (side == Side.YES) {
            m.poolNo += sets;
            m.poolYes = k / m.poolNo;
            yesShares[id][msg.sender] += shares;
            m.totalYes += shares;
        } else {
            m.poolYes += sets;
            m.poolNo = k / m.poolYes;
            noShares[id][msg.sender] += shares;
            m.totalNo += shares;
        }
        m.collateral += sets;
        m.volume += amount;
        emit Bought(id, msg.sender, side, amount, fee, shares, priceYesBps(id));
    }

    /// @notice Cash out: sell shares back to the AMM at the live price.
    function sell(uint256 id, Side side, uint256 shares, uint256 minNet)
        external nonReentrant returns (uint256 net)
    {
        Market storage m = markets[id];
        require(m.exists && !m.resolved, "not open");
        require(block.timestamp < m.closesAt, "trading closed");
        require(shares > 0, "zero shares");
        uint256 held = side == Side.YES ? yesShares[id][msg.sender] : noShares[id][msg.sender];
        require(shares <= held, "not enough shares");
        (uint256 gross, uint256 fee, uint256 netOut) = quoteSell(id, side, shares);
        net = netOut;
        require(net > 0 && net >= minNet, "slippage");
        require(gross <= m.collateral, "insolvent");

        uint256 own = side == Side.YES ? m.poolYes : m.poolNo;
        uint256 other = side == Side.YES ? m.poolNo : m.poolYes;
        uint256 newOwn = own + shares - gross;
        uint256 newOther = other - gross;
        if (side == Side.YES) {
            m.poolYes = newOwn; m.poolNo = newOther;
            yesShares[id][msg.sender] -= shares; m.totalYes -= shares;
        } else {
            m.poolNo = newOwn; m.poolYes = newOther;
            noShares[id][msg.sender] -= shares; m.totalNo -= shares;
        }
        m.collateral -= gross;
        m.volume += gross;
        if (fee > 0) require(usdc.transfer(feeRecipient, fee), "fee failed");
        require(usdc.transfer(msg.sender, net), "payout failed");
        emit Sold(id, msg.sender, side, shares, gross, fee, net, priceYesBps(id));
    }

    function resolve(uint256 id, Side outcome) external onlyOwner {
        Market storage m = markets[id];
        require(m.exists && !m.resolved, "not resolvable");
        require(block.timestamp >= m.closesAt, "not closed yet");
        m.resolved = true;
        m.outcome = outcome;
        emit Resolved(id, outcome);
    }

    /// @notice Winning shares pay 1 USDC each. Losing shares pay nothing.
    function claim(uint256 id) external nonReentrant returns (uint256 payout) {
        Market storage m = markets[id];
        require(m.exists && m.resolved, "not resolved");
        if (m.outcome == Side.YES) {
            payout = yesShares[id][msg.sender];
            require(payout > 0, "nothing to claim");
            yesShares[id][msg.sender] = 0;
            m.totalYes -= payout;
        } else {
            payout = noShares[id][msg.sender];
            require(payout > 0, "nothing to claim");
            noShares[id][msg.sender] = 0;
            m.totalNo -= payout;
        }
        require(payout <= m.collateral, "insolvent");
        m.collateral -= payout;
        require(usdc.transfer(msg.sender, payout), "payout failed");
        emit Claimed(id, msg.sender, payout);
    }

    /// @notice Owner reclaims house liquidity left after reserving every
    ///         outstanding winning share at 1 USDC. Winners can always claim.
    function withdrawResidual(uint256 id, address to) external onlyOwner nonReentrant returns (uint256 amount) {
        Market storage m = markets[id];
        require(m.exists && m.resolved, "not resolved");
        require(to != address(0), "to zero");
        uint256 reserve = m.outcome == Side.YES ? m.totalYes : m.totalNo;
        require(m.collateral > reserve, "no residual");
        amount = m.collateral - reserve;
        m.collateral = reserve;
        require(usdc.transfer(to, amount), "transfer failed");
        emit ResidualWithdrawn(id, to, amount);
    }

    function _sqrt(uint256 x) internal pure returns (uint256 y) {
        if (x == 0) return 0;
        y = x;
        uint256 z = (x + 1) / 2;
        while (z < y) { y = z; z = (x / z + z) / 2; }
    }
}

/// @notice Sponsor prize pool: sponsors deposit USDC, owner pays the weekly
///         top 5 (leaderboard computed offchain, payouts verifiable onchain).
contract SponsorPrizePool {
    IERC20 public immutable usdc;
    address public owner;
    uint256 public totalDeposited;
    uint256 public totalPaidOut;
    uint256 public round;
    uint256 private _lock = 1;
    mapping(address => uint256) public sponsorDeposits;

    event Deposited(address indexed sponsor, uint256 amount);
    event PaidOut(uint256 indexed round, address indexed winner, uint256 amount);
    event LeftoverWithdrawn(address indexed to, uint256 amount);

    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }
    modifier nonReentrant() { require(_lock == 1, "reentrant"); _lock = 2; _; _lock = 1; }

    constructor(address _usdc) {
        require(_usdc != address(0), "usdc zero");
        require(IERC20(_usdc).decimals() == 6, "usdc must be 6dp");
        usdc = IERC20(_usdc);
        owner = msg.sender;
    }

    function deposit(uint256 amount) external nonReentrant {
        require(amount > 0, "zero");
        require(usdc.transferFrom(msg.sender, address(this), amount), "pay failed");
        sponsorDeposits[msg.sender] += amount;
        totalDeposited += amount;
        emit Deposited(msg.sender, amount);
    }

    /// @notice Pay weekly winners (max 5, the UniPred top-5 prize board).
    function payout(address[] calldata winners, uint256[] calldata amounts) external onlyOwner nonReentrant {
        require(winners.length > 0 && winners.length <= 5, "1-5 winners");
        require(winners.length == amounts.length, "length mismatch");
        uint256 sum;
        for (uint256 i = 0; i < amounts.length; i++) {
            require(winners[i] != address(0) && amounts[i] > 0, "bad payout");
            sum += amounts[i];
        }
        require(sum <= usdc.balanceOf(address(this)), "pool too small");
        round += 1;
        totalPaidOut += sum;
        for (uint256 i = 0; i < winners.length; i++) {
            require(usdc.transfer(winners[i], amounts[i]), "payout failed");
            emit PaidOut(round, winners[i], amounts[i]);
        }
    }

    function withdrawLeftover(address to, uint256 amount) external onlyOwner nonReentrant {
        require(to != address(0) && amount > 0, "bad withdraw");
        require(amount <= usdc.balanceOf(address(this)), "pool too small");
        require(usdc.transfer(to, amount), "transfer failed");
        emit LeftoverWithdrawn(to, amount);
    }
}

/// @notice TESTNET ONLY mock USDC (6dp) with open faucet. Never deploy on mainnet.
contract MockUSDC {
    string public name = "Mock USDC (UniPred testnet)";
    string public symbol = "USDC";
    uint8 public decimals = 6;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    event Transfer(address indexed from, address indexed to, uint256 amount);
    event Approval(address indexed owner, address indexed spender, uint256 amount);

    function faucet(uint256 amount) external {
        require(amount > 0 && amount <= 10_000e6, "faucet max 10000");
        totalSupply += amount;
        balanceOf[msg.sender] += amount;
        emit Transfer(address(0), msg.sender, amount);
    }
    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }
    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount); return true;
    }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        require(a >= amount, "allowance");
        if (a != type(uint256).max) allowance[from][msg.sender] = a - amount;
        _move(from, to, amount); return true;
    }
    function _move(address from, address to, uint256 amount) internal {
        require(to != address(0), "to zero");
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
