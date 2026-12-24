import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "./i18n";
import {
  CountrySelect,
  ISO_COUNTRY_CODES,
  TimeZoneSelect,
  countryOptions,
  timeZoneOptions,
} from "./reference-selects";

describe("timeZoneOptions", () => {
  it("offers UTC plus every runtime IANA zone, without duplicates", () => {
    const options = timeZoneOptions("Asia/Riyadh");
    const values = options.map((option) => option.value);
    expect(values[0]).toBe("UTC");
    expect(values).toContain("Asia/Riyadh");
    expect(values).toContain("Asia/Aden");
    expect(new Set(values).size).toBe(values.length);
    expect(options.every((option) => !option.legacy)).toBe(true);
  });

  it("keeps a stored zone the runtime does not list as its own option", () => {
    const options = timeZoneOptions("Custom/Zone");
    expect(options[0]).toEqual({ value: "Custom/Zone", label: "Custom/Zone", legacy: true });
    expect(options.map((option) => option.value)).toContain("Asia/Riyadh");
  });

  it("adds no legacy option for an empty stored value", () => {
    expect(timeZoneOptions("").some((option) => option.legacy)).toBe(false);
    expect(timeZoneOptions(null).some((option) => option.legacy)).toBe(false);
  });
});

describe("countryOptions", () => {
  it("lists the 249 ISO alpha-2 codes once each", () => {
    expect(ISO_COUNTRY_CODES).toHaveLength(249);
    expect(new Set(ISO_COUNTRY_CODES).size).toBe(249);
    expect(ISO_COUNTRY_CODES).toContain("SA");
    expect(ISO_COUNTRY_CODES).toContain("YE");
    expect(countryOptions("en")).toHaveLength(249);
  });

  it("labels codes with the country name in the interface language", () => {
    const arabic = countryOptions("ar").find((option) => option.value === "SA");
    const english = countryOptions("en").find((option) => option.value === "SA");
    expect(arabic?.label).toBe("المملكة العربية السعودية (SA)");
    expect(english?.label).toBe("Saudi Arabia (SA)");
  });

  it("keeps a stored code outside the ISO list as its own option", () => {
    const options = countryOptions("en", "XX");
    expect(options[0]).toEqual({ value: "XX", label: "XX", legacy: true });
    expect(options).toHaveLength(250);
  });

  it("adds no legacy option for a stored ISO code or an empty value", () => {
    expect(countryOptions("en", "SA").some((option) => option.legacy)).toBe(false);
    expect(countryOptions("en", "").some((option) => option.legacy)).toBe(false);
    expect(countryOptions("en", null).some((option) => option.legacy)).toBe(false);
  });
});

describe("reference selects render", () => {
  it("renders the stored time zone selected, legacy values included", () => {
    const known = renderToStaticMarkup(
      <I18nProvider initialLocale="ar">
        <TimeZoneSelect value="Asia/Riyadh" onChange={() => undefined} ariaLabel="Time zone" required />
      </I18nProvider>,
    );
    expect(known).toContain('<option value="Asia/Riyadh" selected="">Asia/Riyadh</option>');

    const legacy = renderToStaticMarkup(
      <I18nProvider initialLocale="ar">
        <TimeZoneSelect value="Custom/Zone" onChange={() => undefined} ariaLabel="Time zone" required />
      </I18nProvider>,
    );
    expect(legacy).toContain('<option value="Custom/Zone" selected="">Custom/Zone</option>');
  });

  it("renders the country select with an empty choice and the stored code selected", () => {
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="ar">
        <CountrySelect name="countryCode" defaultValue="SA" ariaLabel="Country code" />
      </I18nProvider>,
    );
    expect(html).toContain('<option value="">—</option>');
    expect(html).toContain('<option value="SA" selected="">المملكة العربية السعودية (SA)</option>');
  });

  it("renders a legacy country code selected instead of dropping it", () => {
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <CountrySelect name="countryCode" defaultValue="XX" ariaLabel="Country code" />
      </I18nProvider>,
    );
    expect(html).toContain('<option value="XX" selected="">XX</option>');
  });
});
