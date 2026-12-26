import Link from "next/link";
import type { ReactNode } from "react";

interface Props {
  feePct: number;
  exitFeePct: number;
  referralPct: number;
  /** Compact version for the acceptance popup. */
  compact?: boolean;
}

/** The single source of UniPred's house rules: used on /rules and in the must-accept popup. */
export function HouseRules({ feePct, exitFeePct, referralPct, compact = false }: Props) {
  const sections: Array<{ title: string; items: ReactNode[] }> = [
    {
      title: "How trading works",
      items: [
        <>
          <b>New markets</b> use live prices: your money buys YES or NO shares at the current price, prices move with every
          trade, and each winning share pays <b>about $0.07 testnet USDC</b>.
        </>,
        <>
          <b>Older pool markets</b> use pool trading: every trade goes into its YES side or NO side, and when the result is
          confirmed, everyone who traded on the winning side gets <b>their amount back plus a share of the other side</b>, in
          proportion to how much they traded.
        </>,
        <>
          On pool markets, UniPred keeps <b>{feePct}% of the profit</b> as its fee. You never get back less than your
          amount if your side is correct in a pool market.
        </>,
        <>
          Prices and return estimates can move as other people trade, until trading closes.
        </>,
        <>
          <b>Cash-out opens halfway to closing.</b> On new markets you sell part or all of your shares at the live price,
          so cashing out can return a profit or a loss. On pool markets you get back the amount you take out minus a{" "}
          <b>{exitFeePct}% exit fee</b>.
        </>,
        <>
          On pool markets, if nobody traded on the losing side, winners get their amount back. If nobody traded on the winning
          side, everyone is refunded.
        </>,
      ],
    },
    {
      title: "How results are decided",
      items: [
        <>Trading stops at the closing time. Anything that happens after it counts as NO.</>,
        <>
          Only the official source named on the market decides the result. Screenshots, rumours and group-chat posts
          don&apos;t count.
        </>,
        <>Winners are paid straight to their wallet as soon as a UniPred admin confirms the result.</>,
        <>
          If the source hasn&apos;t confirmed an outcome within 7 days of closing, or a market turns out to be unclear or
          unfair, it is cancelled and every amount is refunded in full.
        </>,
      ],
    },
    {
      title: "Your account and your money",
      items: [
        <>You must be 18 or older. Only trade with money you can afford to lose.</>,
        <>
          <b>One person, one account.</b> Your full name is locked at sign-up and must match your bank account.
        </>,
        <>
          Withdrawals only go to a bank account in your own name. Fund your wallet from your own account too.
        </>,
        <>
          Trying bank accounts in someone else&apos;s name, or linking the same bank account to more than one UniPred
          account, gets your account <b>suspended</b>. Balances of accounts suspended for fraud may be withheld while we
          investigate, as set out in our Terms.
        </>,
        <>
          You can <b>send money to another member</b> by username, any amount up to your wallet balance. You need at least 3 trades placed,
          and both accounts must be at least 3 days old with a verified bank account in the owner&apos;s name. Transfers
          are final.
        </>,
        <>
          Invite friends with your link and earn <b>{referralPct}% of UniPred&apos;s fee</b> on their trades, paid from the
          fee when each market resolves. You start earning from a friend once they&apos;re <b>active</b>: at least 5 trades a
          day for 3 days in a row.
        </>,
        <>
          No market may target a private individual, encourage harm, or be about something a trader can secretly
          control. Such markets are cancelled and refunded.
        </>,
      ],
    },
  ];

  return (
    <div className={compact ? "space-y-4" : "space-y-6"}>
      {sections.map((s) => (
        <section key={s.title}>
          <h2 className={`font-bold text-white ${compact ? "mb-1.5 text-sm" : "mb-2 text-base"}`}>{s.title}</h2>
          <ol className={`list-decimal space-y-1.5 pl-5 leading-relaxed text-white/80 ${compact ? "text-[13px]" : "text-sm"}`}>
            {s.items.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ol>
        </section>
      ))}
      <p className={`text-muted ${compact ? "text-xs" : "text-sm"}`}>
        Full details are in our{" "}
        <Link href="/terms" className="text-brand underline" target={compact ? "_blank" : undefined}>
          Terms &amp; Conditions
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="text-brand underline" target={compact ? "_blank" : undefined}>
          Privacy Policy
        </Link>
        .
      </p>
    </div>
  );
}
