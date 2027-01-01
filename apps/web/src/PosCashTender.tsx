import { useI18n } from "./i18n";
import { Button } from "./ui";
import { posAmountRemaining, posChangeDue, posDecimal, posMoneyText, posQuickCashAmounts } from "./pos-experience-money";

/**
 * Cash tender aid beside the basket: quick amounts (exact, then the nearest
 * covering 10/50/100/500) and the customer's change in large type.
 * Presentation only — the tendered amount is never sent to the server and
 * never blocks checkout; the server still calculates tax and the final total,
 * so the figures follow the displayed before-tax subtotal (see the note).
 */
export function PosCashTender({ total, currencyCode, blocked, tendered, onTenderedChange }: {
  total: string | null; currencyCode: string; blocked: boolean;
  tendered: string; onTenderedChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const suggestions = posQuickCashAmounts(total);
  const change = posChangeDue(total, tendered);
  const remaining = posAmountRemaining(total, tendered);
  const tenderedCanonical = posDecimal(tendered, 4);
  if (suggestions.length === 0) return null;
  return <section className="pos-cash-tender" aria-labelledby="pos-cash-tender-title">
    <h3 id="pos-cash-tender-title">{t("pos.cashTender")}</h3>
    <div className="pos-cash-tender-quick">
      {suggestions.map((amount, index) => <Button key={amount} type="button" variant="secondary"
        className="pos-cash-tender-amount" disabled={blocked}
        aria-pressed={tenderedCanonical === amount}
        aria-label={index === 0 ? `${t("pos.exactAmount")} ${posMoneyText(amount)} ${currencyCode}` : `${posMoneyText(amount)} ${currencyCode}`}
        onClick={() => onTenderedChange(amount)}>
        {index === 0 ? <><span>{t("pos.exactAmount")}</span><strong><bdi>{posMoneyText(amount)}</bdi></strong></> : <strong><bdi>{posMoneyText(amount)}</bdi></strong>}
      </Button>)}
    </div>
    <label><span>{t("pos.tenderedAmount")}</span>
      <input dir="ltr" inputMode="decimal" value={tendered} disabled={blocked}
        onChange={(event) => onTenderedChange(event.target.value)} /></label>
    {remaining !== null
      ? <p className="pos-cash-tender-remaining" role="status"><span>{t("pos.amountRemaining")}</span>
        <strong><bdi>{posMoneyText(remaining)}</bdi> <bdi>{currencyCode}</bdi></strong></p>
      : <p className="pos-cash-tender-change" role="status"><span>{t("pos.changeDue")}</span>
        <strong><bdi>{posMoneyText(change)}</bdi> <bdi>{currencyCode}</bdi></strong></p>}
    <p className="pos-cash-tender-note">{t("pos.quickCashNote")}</p>
  </section>;
}
