require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Throwaway testnet deployer key lives OUTSIDE the repo, mode 600.
// Never commit it, never print it. See docs/ONCHAIN.md.
function deployerKey() {
  const p = path.join(os.homedir(), "workspace/secrets/unipred-elysium-deployer.json");
  try {
    return [JSON.parse(fs.readFileSync(p, "utf8")).privateKey];
  } catch {
    return [];
  }
}

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true } },
  networks: {
    elysiumTestnet: {
      url: "https://testnet-rpc.elysium.kinetiq.xyz",
      chainId: 99801,
      accounts: deployerKey(),
    },
    // Mainnet (99901) intentionally NOT configured for deployment in phase 1.
  },
};
