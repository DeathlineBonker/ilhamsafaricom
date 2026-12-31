// Community Manage mounts payment's desk (contract payment best
// practice generik §3a): the desk is payment's, community only
// injects its Manage transport + the one confirm dialog
// (confirmDialog — Fase 4: Payment has no local modal system).
import { PaymentDesk } from "../../../payment/src/PaymentDesk";
import { call } from "./api";
import { confirmDialog } from "../confirm-dialog";

export function PaymentTab({ notify, onDirtyChange, isOwner = false }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  isOwner?: boolean;
}) {
  return <PaymentDesk call={call} notify={notify} onDirtyChange={onDirtyChange}
    isOwner={isOwner} confirm={confirmDialog} />;
}
