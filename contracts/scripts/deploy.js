// Deploy UniPred onchain phase 1 to Elysium TESTNET (chain 99801) only.
// MockUSDC + UniPredMarkets (1% fee) + SponsorPrizePool + one seeded demo market.
// Refuses any other chain. Deployer key: ~/workspace/secrets/unipred-elysium-deployer.json
const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const net = await ethers.provider.getNetwork();
  if (net.chainId !== 99801n) throw new Error(`Refusing: chain ${net.chainId}, expected Elysium testnet 99801`);
  const [deployer] = await ethers.getSigners();
  const bal = await ethers.provider.getBalance(deployer.address);
  console.log("deployer", deployer.address, "HYPE", ethers.formatEther(bal));
  if (bal === 0n) throw new Error("Deployer has 0 testnet HYPE — fund it from the Elysium faucet first");

  const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
  await usdc.waitForDeployment();
  const markets = await (await ethers.getContractFactory("UniPredMarkets")).deploy(await usdc.getAddress(), 100);
  await markets.waitForDeployment();
  const pool = await (await ethers.getContractFactory("SponsorPrizePool")).deploy(await usdc.getAddress());
  await pool.waitForDeployment();

  // Seed demo market: 1,000 mock USDC house liquidity, closes in 7 days.
  await (await usdc.faucet(ethers.parseUnits("10000", 6))).wait();
  await (await usdc.approve(await markets.getAddress(), ethers.MaxUint256)).wait();
  const closesAt = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
  await (await markets.createMarket(
    "Will NELFUND pay student upkeep this month?",
    closesAt,
    ethers.parseUnits("1000", 6),
  )).wait();
  // Sponsor pool demo deposit: 500 mock USDC.
  await (await usdc.approve(await pool.getAddress(), ethers.MaxUint256)).wait();
  await (await pool.deposit(ethers.parseUnits("500", 6))).wait();

  const out = {
    chain: "Elysium testnet", chainId: 99801,
    rpc: "https://testnet-rpc.elysium.kinetiq.xyz",
    explorer: "https://elysium.kinetiq.xyz/testnet-explorer",
    deployer: deployer.address,
    mockUsdc: await usdc.getAddress(),
    uniPredMarkets: await markets.getAddress(),
    sponsorPrizePool: await pool.getAddress(),
    demoMarketId: 1, demoMarketClosesAt: closesAt,
    feeBps: 100, deployedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(__dirname, "..", "deployments.testnet.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(e.message); process.exit(1); });
