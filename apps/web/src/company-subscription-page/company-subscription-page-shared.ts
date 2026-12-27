export type Notice = (message: string, tone?: "success" | "error") => void;

export const moneyText = (value: string | null, currency: string, fallback: string) =>
  value === null ? fallback : `${value} ${currency}`;
