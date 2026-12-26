import { useAuthorization } from "../authorization-context";
import type { RetailSetupTarget } from "../retail-onboarding-model";
import "../pos-experience-styles.css";
import { PosExperience } from "./PosExperience";
import type { Notice } from "./pos-page-shared";

export function PosPage({ notify, onOpenSetupTarget }: { notify: Notice; onOpenSetupTarget?: (target: RetailSetupTarget) => void }) {
  const { user, selectedCompany, permissions, modules } = useAuthorization();
  // Identity/company/capability changes unmount scanners and all pending reads.
  return <PosExperience key={JSON.stringify([user.id, selectedCompany?.id, permissions, modules])} notify={notify} onOpenSetupTarget={onOpenSetupTarget} />;
}
