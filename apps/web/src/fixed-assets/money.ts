// The API takes money as text with exactly four decimals.

/**
 * A typed amount in the API's money form, four decimals: "800.5" becomes
 * "800.5000". Text that is not a plain amount is sent as typed for the server
 * to refuse.
 */
export function moneyText(value: string) {
  const text = value.trim();
  const match = /^([0-9]+)(?:\.([0-9]{0,4}))?$/u.exec(text);
  if (!match) return text;
  const whole = match[1]!.replace(/^0+(?=[0-9])/u, "");
  return `${whole}.${(match[2] ?? "").padEnd(4, "0")}`;
}
