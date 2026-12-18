import { describe, expect, it } from "vitest";
import { groupedSecret } from "./TwoFactorPanel";

describe("two-step verification setup key", () => {
  it("groups the base32 key in fours for manual entry", () => {
    expect(groupedSecret("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP")).toBe("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP");
    expect(groupedSecret("ABCDEF")).toBe("ABCD EF");
  });
});
