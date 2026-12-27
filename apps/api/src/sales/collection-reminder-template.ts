import { Prisma } from "@prisma/client";

/**
 * ADR-140: the text of a collection reminder. Templates are plain text with a
 * fixed set of {{placeholders}}; anything else in braces is refused when saved.
 */
export const reminderPlaceholders = [
  "customerName",
  "companyName",
  "pastDue",
  "totalOutstanding",
  "currency",
  "asOf",
  "oldestDaysOverdue",
] as const;
export type ReminderPlaceholder = (typeof reminderPlaceholders)[number];
export type ReminderValues = Record<ReminderPlaceholder, string>;

export const defaultSubjectTemplate = "تذكير بمستحقات متأخرة لدى {{companyName}}";
export const defaultBodyTemplate = [
  "السادة {{customerName}} المحترمين،",
  "",
  "تحية طيبة، نود تذكيركم بأن لدينا مبالغ متأخرة عن موعد استحقاقها قدرها {{pastDue}} {{currency}} حتى تاريخ {{asOf}}، وإجمالي رصيدكم المستحق {{totalOutstanding}} {{currency}}.",
  "",
  "تجدون أدناه كشفًا بالفواتير المفتوحة، ومرفقًا بصيغة PDF. نرجو التكرم بالسداد في أقرب وقت، وإن كنتم قد سددتم فنرجو تجاهل هذه الرسالة وإفادتنا بتفاصيل السداد.",
  "",
  "مع خالص الشكر والتقدير،",
  "{{companyName}}",
].join("\n");

const placeholderPattern = /\{\{\s*([A-Za-z]+)\s*\}\}/gu;

/** The placeholder names a template uses that are not allowed, or stray braces. */
export function unknownPlaceholders(template: string): string[] {
  const unknown = new Set<string>();
  for (const match of template.matchAll(placeholderPattern)) {
    if (!(reminderPlaceholders as readonly string[]).includes(match[1]!)) unknown.add(match[1]!);
  }
  const stripped = template.replace(placeholderPattern, "");
  if (stripped.includes("{{") || stripped.includes("}}")) unknown.add("{{");
  return [...unknown];
}

export function fillTemplate(template: string, values: ReminderValues) {
  return template.replace(placeholderPattern, (whole, name: string) =>
    (reminderPlaceholders as readonly string[]).includes(name) ? values[name as ReminderPlaceholder] : whole);
}

export function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/** A money string with grouping and two decimals, e.g. "12,500.50". */
export function formatAmount(value: string) {
  const [whole = "0", fraction = ""] = new Prisma.Decimal(value).toFixed(2, Prisma.Decimal.ROUND_HALF_UP).split(".");
  const negative = whole.startsWith("-");
  const digits = negative ? whole.slice(1) : whole;
  return `${negative ? "-" : ""}${digits.replace(/\B(?=(\d{3})+(?!\d))/gu, ",")}.${fraction}`;
}

export type StatementLine = {
  documentNumber: string;
  documentDate: string;
  dueDate: string;
  daysOverdue: number;
  total: string;
  outstanding: string;
};

export type RenderedReminder = {
  subject: string;
  text: string;
  html: string;
};

/** The subject, a plain-text body and an HTML body with the open-invoice table. */
export function renderReminder(input: {
  subjectTemplate: string;
  bodyTemplate: string;
  values: ReminderValues;
  lines: StatementLine[];
}): RenderedReminder {
  const subject = fillTemplate(input.subjectTemplate, input.values).replace(/\s+/gu, " ").trim().slice(0, 200);
  const body = fillTemplate(input.bodyTemplate, input.values);
  const header = ["رقم الفاتورة", "تاريخها", "تاريخ الاستحقاق", "أيام التأخير", "قيمتها", "المتبقي"];
  const rows = input.lines.map((line) => [
    line.documentNumber,
    line.documentDate,
    line.dueDate,
    line.daysOverdue > 0 ? String(line.daysOverdue) : "—",
    formatAmount(line.total),
    formatAmount(line.outstanding),
  ]);
  const textTable = [header, ...rows].map((cells) => cells.join(" | ")).join("\n");
  const text = `${body}\n\n${textTable}\n\nالمتأخر: ${input.values.pastDue} ${input.values.currency}\nإجمالي المستحق: ${input.values.totalOutstanding} ${input.values.currency}`;
  const cell = "border:1px solid #d8dee4;padding:6px 8px;text-align:start";
  const htmlRows = rows
    .map((cells, index) => `<tr${input.lines[index]!.daysOverdue > 0 ? ' style="color:#9a2a2a"' : ""}>${cells.map((value) => `<td style="${cell}">${escapeHtml(value)}</td>`).join("")}</tr>`)
    .join("");
  const html = [
    '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.8;color:#1f2933">',
    body.split(/\r?\n/u).map((paragraph) => paragraph.trim() === "" ? "<br>" : `<p style="margin:0">${escapeHtml(paragraph)}</p>`).join(""),
    '<table style="border-collapse:collapse;margin-top:16px;font-size:14px">',
    `<thead><tr>${header.map((value) => `<th style="${cell};background:#f2f5f7">${escapeHtml(value)}</th>`).join("")}</tr></thead>`,
    `<tbody>${htmlRows}</tbody>`,
    "</table>",
    `<p style="margin-top:12px"><strong>المتأخر:</strong> <span dir="ltr">${escapeHtml(input.values.pastDue)} ${escapeHtml(input.values.currency)}</span><br>`,
    `<strong>إجمالي المستحق:</strong> <span dir="ltr">${escapeHtml(input.values.totalOutstanding)} ${escapeHtml(input.values.currency)}</span></p>`,
    "</div>",
  ].join("");
  return { subject, text, html };
}
