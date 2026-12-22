const { expect } = require("chai");
const { ethers } = require("hardhat");

const U = (n) => ethers.parseUnits(String(n), 6); // USDC / shares, 6dp
const YES = 0, NO = 1;

async function deployAll(feeBps = 100) {
  const [owner, alice, bob, sponsor, stranger] = await ethers.getSigners();
  const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
  const markets = await (await ethers.getContractFactory("UniPredMarkets")).deploy(await usdc.getAddress(), feeBps);
  const pool = await (await ethers.getContractFactory("SponsorPrizePool")).deploy(await usdc.getAddress());
  for (const s of [owner, alice, bob, sponsor]) await usdc.connect(s).faucet(U(10000));
  await usdc.connect(owner).approve(await markets.getAddress(), ethers.MaxUint256);
  for (const s of [alice, bob]) await usdc.connect(s).approve(await markets.getAddress(), ethers.MaxUint256);
  await usdc.connect(sponsor).approve(await pool.getAddress(), ethers.MaxUint256);
  const now = (await ethers.provider.getBlock("latest")).timestamp;
  return { owner, alice, bob, sponsor, stranger, usdc, markets, pool, now };
}

async function makeMarket(ctx, seed = 1000, hours = 24) {
  await ctx.markets.createMarket("Will NELFUND pay upkeep this month?", ctx.now + hours * 3600, U(seed));
  return 1n;
}

describe("UniPredMarkets (Elysium AMM)", function () {
  it("seeds 50/50 and price starts at 50%", async function () {
    const ctx = await deployAll();
    const id = await makeMarket(ctx);
    expect(await ctx.markets.priceYesBps(id)).to.equal(5000n);
    const m = await ctx.markets.markets(id);
    expect(m.poolYes).to.equal(U(1000));
    expect(m.collateral).to.equal(U(1000));
  });

  it("buy YES moves price up, shares match quote, fee taken", async function () {
    const ctx = await deployAll();
    const id = await makeMarket(ctx);
    const [quoted, fee] = await ctx.markets.quoteBuy(id, YES, U(100));
    expect(fee).to.equal(U(1)); // 1%
    const before = await ctx.usdc.balanceOf(ctx.alice.address);
    await ctx.markets.connect(ctx.alice).buy(id, YES, U(100), quoted);
    expect(await ctx.markets.yesShares(id, ctx.alice.address)).to.equal(quoted);
    expect(quoted).to.be.gt(U(100)); // bought below 1 USDC/share
    expect(await ctx.markets.priceYesBps(id)).to.be.gt(5000n);
    expect(before - (await ctx.usdc.balanceOf(ctx.alice.address))).to.equal(U(100));
    expect(await ctx.usdc.balanceOf(ctx.owner.address)).to.be.gt(U(10000) - U(1000)); // fee arrived
  });

  it("buy NO moves YES price down", async function () {
    const ctx = await deployAll();
    const id = await makeMarket(ctx);
    await ctx.markets.connect(ctx.bob).buy(id, NO, U(200), 0);
    expect(await ctx.markets.priceYesBps(id)).to.be.lt(5000n);
    expect(await ctx.markets.noShares(id, ctx.bob.address)).to.be.gt(0n);
  });

  it("cash out (sell) returns live-price value, can profit after price moves", async function () {
    const ctx = await deployAll();
    const id = await makeMarket(ctx);
    await ctx.markets.connect(ctx.alice).buy(id, YES, U(100), 0);
    await ctx.markets.connect(ctx.bob).buy(id, YES, U(500), 0); // pushes YES up
    const shares = await ctx.markets.yesShares(id, ctx.alice.address);
    const [, , net] = await ctx.markets.quoteSell(id, YES, shares);
    expect(net).to.be.gt(U(100)); // profit
    const before = await ctx.usdc.balanceOf(ctx.alice.address);
    await ctx.markets.connect(ctx.alice).sell(id, YES, shares, net);
    expect((await ctx.usdc.balanceOf(ctx.alice.address)) - before).to.equal(net);
    expect(await ctx.markets.yesShares(id, ctx.alice.address)).to.equal(0n);
  });

  it("resolve + claim pays winning share exactly 1 USDC, loser gets nothing", async function () {
    const ctx = await deployAll();
    const id = await makeMarket(ctx);
    await ctx.markets.connect(ctx.alice).buy(id, YES, U(100), 0);
    await ctx.markets.connect(ctx.bob).buy(id, NO, U(100), 0);
    const aliceShares = await ctx.markets.yesShares(id, ctx.alice.address);
    await ethers.provider.send("evm_increaseTime", [25 * 3600]);
    await ethers.provider.send("evm_mine", []);
    await ctx.markets.resolve(id, YES);
    const before = await ctx.usdc.balanceOf(ctx.alice.address);
    await ctx.markets.connect(ctx.alice).claim(id);
    expect((await ctx.usdc.balanceOf(ctx.alice.address)) - before).to.equal(aliceShares);
    await expect(ctx.markets.connect(ctx.bob).claim(id)).to.be.revertedWith("nothing to claim");
    await expect(ctx.markets.connect(ctx.alice).claim(id)).to.be.revertedWith("nothing to claim"); // no double claim
  });

  it("owner withdraws residual only after reserving winners", async function () {
    const ctx = await deployAll();
    const id = await makeMarket(ctx);
    await ctx.markets.connect(ctx.alice).buy(id, YES, U(100), 0);
    await ethers.provider.send("evm_increaseTime", [25 * 3600]);
    await ethers.provider.send("evm_mine", []);
    await ctx.markets.resolve(id, YES);
    await ctx.markets.withdrawResidual(id, ctx.owner.address);
    // winner can still claim in full afterwards
    const shares = await ctx.markets.yesShares(id, ctx.alice.address);
    const before = await ctx.usdc.balanceOf(ctx.alice.address);
    await ctx.markets.connect(ctx.alice).claim(id);
    expect((await ctx.usdc.balanceOf(ctx.alice.address)) - before).to.equal(shares);
    const m = await ctx.markets.markets(id);
    expect(m.collateral).to.equal(0n);
  });

  it("unauthorized: only owner creates/resolves/sets fee", async function () {
    const ctx = await deployAll();
    const id = await makeMarket(ctx);
    await expect(ctx.markets.connect(ctx.stranger).createMarket("x?", ctx.now + 3600, U(10))).to.be.revertedWith("not owner");
    await expect(ctx.markets.connect(ctx.stranger).resolve(id, YES)).to.be.revertedWith("not owner");
    await expect(ctx.markets.connect(ctx.stranger).setFee(0, ctx.stranger.address)).to.be.revertedWith("not owner");
    await expect(ctx.markets.connect(ctx.stranger).withdrawResidual(id, ctx.stranger.address)).to.be.revertedWith("not owner");
  });

  it("edge: closed market, slippage, min trade, oversell, early resolve, bad seed", async function () {
    const ctx = await deployAll();
    await expect(ctx.markets.createMarket("x?", ctx.now - 1, U(10))).to.be.revertedWith("closes in past");
    await expect(ctx.markets.createMarket("x?", ctx.now + 3600, U("0.5"))).to.be.revertedWith("seed at least 1 USDC");
    const id = await makeMarket(ctx);
    await expect(ctx.markets.connect(ctx.alice).buy(id, YES, U("0.001"), 0)).to.be.revertedWith("min 0.01 USDC");
    const [quoted] = await ctx.markets.quoteBuy(id, YES, U(10));
    await expect(ctx.markets.connect(ctx.alice).buy(id, YES, U(10), quoted + 1n)).to.be.revertedWith("slippage");
    await expect(ctx.markets.connect(ctx.alice).sell(id, YES, U(1), 0)).to.be.revertedWith("not enough shares");
    await expect(ctx.markets.resolve(id, YES)).to.be.revertedWith("not closed yet");
    await expect(ctx.markets.connect(ctx.alice).claim(id)).to.be.revertedWith("not resolved");
    await ethers.provider.send("evm_increaseTime", [25 * 3600]);
    await ethers.provider.send("evm_mine", []);
    await expect(ctx.markets.connect(ctx.alice).buy(id, YES, U(10), 0)).to.be.revertedWith("trading closed");
  });

  it("solvency: contract USDC always covers market collateral", async function () {
    const ctx = await deployAll();
    const id = await makeMarket(ctx, 500);
    await ctx.markets.connect(ctx.alice).buy(id, YES, U(300), 0);
    await ctx.markets.connect(ctx.bob).buy(id, NO, U(250), 0);
    const half = (await ctx.markets.yesShares(id, ctx.alice.address)) / 2n;
    await ctx.markets.connect(ctx.alice).sell(id, YES, half, 0);
    const m = await ctx.markets.markets(id);
    expect(await ctx.usdc.balanceOf(await ctx.markets.getAddress())).to.equal(m.collateral);
    expect(m.collateral).to.be.gte(m.totalYes > m.totalNo ? m.totalYes : m.totalNo);
  });
});

describe("SponsorPrizePool", function () {
  it("sponsor deposits, owner pays top 5, totals tracked", async function () {
    const ctx = await deployAll();
    await ctx.pool.connect(ctx.sponsor).deposit(U(500));
    expect(await ctx.pool.totalDeposited()).to.equal(U(500));
    const winners = [ctx.alice.address, ctx.bob.address];
    const before = await ctx.usdc.balanceOf(ctx.alice.address);
    await ctx.pool.payout(winners, [U(300), U(200)]);
    expect((await ctx.usdc.balanceOf(ctx.alice.address)) - before).to.equal(U(300));
    expect(await ctx.pool.totalPaidOut()).to.equal(U(500));
    expect(await ctx.pool.round()).to.equal(1n);
  });

  it("rejects >5 winners, overspend, non-owner payout", async function () {
    const ctx = await deployAll();
    await ctx.pool.connect(ctx.sponsor).deposit(U(100));
    const six = Array(6).fill(ctx.alice.address);
    await expect(ctx.pool.payout(six, Array(6).fill(U(1)))).to.be.revertedWith("1-5 winners");
    await expect(ctx.pool.payout([ctx.alice.address], [U(101)])).to.be.revertedWith("pool too small");
    await expect(ctx.pool.connect(ctx.stranger).payout([ctx.alice.address], [U(1)])).to.be.revertedWith("not owner");
  });
});

describe("MockUSDC", function () {
  it("faucet + transfer + allowance", async function () {
    const ctx = await deployAll();
    expect(await ctx.usdc.decimals()).to.equal(6n);
    await ctx.usdc.connect(ctx.alice).transfer(ctx.bob.address, U(5));
    await expect(ctx.usdc.connect(ctx.alice).faucet(U(20000))).to.be.revertedWith("faucet max 10000");
  });
});
