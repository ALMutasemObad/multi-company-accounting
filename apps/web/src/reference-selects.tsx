import { useMemo } from "react";
import { useI18n } from "./i18n";

/**
 * Reference-value selects (task 52): the company time zone and the
 * customer/supplier address country were free-text fields, so a typo was
 * stored verbatim. These selects offer the canonical values while keeping
 * any previously stored value that is not in the list as its own option,
 * so saving an untouched form sends the stored value back unchanged.
 */

// ISO 3166-1 alpha-2 codes (249), space separated to keep the list compact.
const ISO_COUNTRY_CODE_LIST =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT " +
  "MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
  "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG " +
  "UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW";

export const ISO_COUNTRY_CODES: readonly string[] = ISO_COUNTRY_CODE_LIST.split(" ");

export type ReferenceOption = { value: string; label: string; legacy: boolean };

/** "UTC" first (as the registration options do), then every IANA zone the runtime knows. */
export function timeZoneOptions(current?: string | null): ReferenceOption[] {
  const zones = [...new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])];
  const options = zones.map((zone) => ({ value: zone, label: zone, legacy: false }));
  const stored = current?.trim() ?? "";
  if (stored && !zones.includes(stored)) {
    options.unshift({ value: stored, label: stored, legacy: true });
  }
  return options;
}

/** ISO codes labelled with the country name in the interface language first, so the list sorts and
 * type-ahead finds a country by its name; the code follows in brackets. */
export function countryOptions(intlLocale: string, current?: string | null): ReferenceOption[] {
  let displayNames: Intl.DisplayNames | null = null;
  try {
    displayNames = new Intl.DisplayNames([intlLocale], { type: "region" });
  } catch {
    displayNames = null;
  }
  const options = ISO_COUNTRY_CODES.map((code) => {
    const name = displayNames?.of(code);
    return { value: code, label: name && name !== code ? `${name} (${code})` : code, legacy: false };
  });
  const collator = new Intl.Collator(intlLocale);
  options.sort((a, b) => collator.compare(a.label, b.label));
  const stored = current?.trim() ?? "";
  if (stored && !ISO_COUNTRY_CODES.includes(stored)) {
    const name = displayNames?.of(stored);
    options.unshift({
      value: stored,
      label: name && name !== stored ? `${name} (${stored})` : stored,
      legacy: true,
    });
  }
  return options;
}

export function TimeZoneSelect({
  value,
  onChange,
  ariaLabel,
  disabled,
  required,
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  disabled?: boolean;
  required?: boolean;
}) {
  const options = useMemo(() => timeZoneOptions(value), [value]);
  return (
    <select
      aria-label={ariaLabel}
      dir="ltr"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
      required={required}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}

export function CountrySelect({
  name,
  defaultValue,
  ariaLabel,
  disabled,
}: {
  name: string;
  defaultValue?: string | null;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const { intlLocale } = useI18n();
  const stored = defaultValue ?? "";
  const options = useMemo(() => countryOptions(intlLocale, stored), [intlLocale, stored]);
  return (
    <select name={name} defaultValue={stored} aria-label={ariaLabel} disabled={disabled}>
      <option value="">—</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  );
}
