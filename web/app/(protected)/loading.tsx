import { SessionGuardPlaceholder } from "../../components/auth/SessionGuardPlaceholder.tsx";

export default function ProtectedLoading() {
  return <SessionGuardPlaceholder />;
}
