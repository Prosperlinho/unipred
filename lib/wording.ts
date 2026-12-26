/**
 * UniPred says "trade", not "bet". Messages written by the database (errors, wallet history,
 * notifications) still use the old word, so we reword them on the way to the screen.
 */
const RULES: Array<[RegExp, string]> = [
  [/\bplace a bet\b/g, "make a trade"],
  [/\bPlace a bet\b/g, "Make a trade"],
  [/\bplacing a bet\b/g, "making a trade"],
  [/\bbettors\b/g, "traders"],
  [/\bBettors\b/g, "Traders"],
  [/\bbettor\b/g, "trader"],
  [/\bBettor\b/g, "Trader"],
  [/\bbetting\b/g, "trading"],
  [/\bBetting\b/g, "Trading"],
  [/\bbets\b/g, "trades"],
  [/\bBets\b/g, "Trades"],
  [/\bbet\b/g, "trade"],
  [/\bBet\b/g, "Trade"],
  [/\bstaking\b/g, "trading"],
  [/\bStaking\b/g, "Trading"],
  [/\bstakes\b/g, "amounts"],
  [/\bStakes\b/g, "Amounts"],
  [/\bstaked\b/g, "traded"],
  [/\bStaked\b/g, "Traded"],
  [/\bstake\b/g, "amount"],
  [/\bStake\b/g, "Amount"],
  [/\bodds\b/g, "price"],
  [/\bOdds\b/g, "Price"],
  [/\bwinnings\b/g, "profit"],
  [/\bWinnings\b/g, "Profit"],
  [/\bwager(s|ing)?\b/gi, "trade"],
  [/\bgambling\b/gi, "trading"],
];

export function tradeWording(text: string): string;
export function tradeWording(text: string | null | undefined): string | null | undefined;
export function tradeWording(text: string | null | undefined) {
  if (!text) return text;
  let out = text;
  for (const [re, to] of RULES) out = out.replace(re, to);
  // Stored ledger/notification descriptions carry old naira amounts
  // ("Traded ₦279,632 on NO (pays ₦...)"). Show testnet USDC instead.
  out = out.replace(/(?:₦|NGN\s*)([\d,]+(?:\.\d+)?)/gi, (_m, n: string) => {
    const usd = Number(n.replace(/,/g, "")) / 1398.16;
    return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  });
  return out;
}
