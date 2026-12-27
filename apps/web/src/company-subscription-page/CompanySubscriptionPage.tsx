import { useAuthorization } from "../authorization-context";
import type { CurrentAuthorization } from "../types";
import { authorizationScope } from "../optional-modules/authorization-scope";
import { CompanySubscriptionBody } from "./CompanySubscriptionBody";
import type { Notice } from "./company-subscription-page-shared";

export function CompanySubscriptionPage({ notify, onAuthorizationRead }: { notify: Notice; onAuthorizationRead?: (value: CurrentAuthorization) => void }) {
  const authorization = useAuthorization();
  const { selectedCompany, user, permissionSet } = authorization;
  if (!selectedCompany || !permissionSet.has("subscriptions.view")) return null;
  const scope = authorizationScope(authorization);
  return <CompanySubscriptionBody key={scope} authorization={authorization} onAuthorizationRead={onAuthorizationRead} notify={notify} companyId={selectedCompany.id} scope={`${user.id}:${selectedCompany.id}`} />;
}
