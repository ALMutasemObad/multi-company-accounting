import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { I18nProvider } from "./i18n";
import { loadLocale } from "./i18n/core";

beforeAll(async () => { await loadLocale("ar"); });
import { FilterField, ListEmptyState, SearchFilter } from "./ui";

function render(node: React.ReactNode) {
  return renderToStaticMarkup(<I18nProvider initialLocale="ar">{node}</I18nProvider>);
}

describe("list toolbar components (task 54)", () => {
  it("renders a visible label above a filter control", () => {
    const html = render(
      <FilterField label="حالة المستند">
        <select aria-label="حالة المستند" value="" onChange={() => undefined}>
          <option value="">كل الحالات</option>
        </select>
      </FilterField>,
    );
    expect(html).toContain('<label class="filter-field"><span>حالة المستند</span>');
  });

  it("labels the search field once and keeps the placeholder descriptive", () => {
    const html = render(
      <SearchFilter
        label="البحث في الفواتير"
        placeholder="رقم المستند أو العميل أو البيان"
        value=""
        onChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(html).toContain("البحث في الفواتير");
    expect(html).toContain('placeholder="رقم المستند أو العميل أو البيان"');
    expect(html).not.toContain('placeholder="بحث');
    // The submit control is an icon button named for assistive technology,
    // so the word "بحث" does not sit inside the field as a second label.
    expect(html).toContain('aria-label="بحث"');
    expect(html).not.toContain(">بحث</button>");
  });

  it("points the unfiltered empty state at the header create button, with no second create button", () => {
    const html = render(
      <ListEmptyState
        filtered={false}
        title="لا توجد فواتير بعد"
        description="أنشئ فاتورة مبيعات لتبدأ دورة الذمم والتحصيل."
        createActionLabel="فاتورة جديدة"
        onClearFilters={() => undefined}
      />,
    );
    expect(html).toContain("لا توجد فواتير بعد");
    expect(html).toContain("استخدم زر «فاتورة جديدة» في أعلى الصفحة للبدء.");
    expect(html).not.toContain("<button");
  });

  it("gives no create instruction when the user cannot create", () => {
    const html = render(
      <ListEmptyState
        filtered={false}
        title="لا توجد سندات قبض بعد"
        description="ستظهر السجلات هنا حين ينشئها من يملك صلاحية الإنشاء."
        onClearFilters={() => undefined}
      />,
    );
    expect(html).toContain("ستظهر السجلات هنا حين ينشئها من يملك صلاحية الإنشاء.");
    expect(html).not.toContain("أعلى الصفحة");
    expect(html).not.toContain("<button");
  });

  it("distinguishes filtered emptiness and offers to clear the filters", () => {
    const html = render(
      <ListEmptyState
        filtered
        title="لا توجد فواتير بعد"
        description="أنشئ فاتورة مبيعات لتبدأ دورة الذمم والتحصيل."
        createActionLabel="فاتورة جديدة"
        onClearFilters={() => undefined}
      />,
    );
    expect(html).toContain("لا نتائج لهذه المرشحات");
    expect(html).toContain("مسح المرشحات");
    expect(html).not.toContain("لا توجد فواتير بعد");
    expect(html).not.toContain("فاتورة جديدة");
  });
});
