// Community Manage mounts payment's desk (contract payment best
// practice generik §3a): the desk is payment's, community only
// injects its Manage transport + confirm dialog.
import { PaymentDesk } from "../../../payment/src/PaymentDesk";
import { call } from "./api";
import { useConfirm } from "./ui";

export function PaymentTab({ notify, onDirtyChange, isOwner = false }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  isOwner?: boolean;
}) {
  const [dialog, ask] = useConfirm();
  return <PaymentDesk call={call} notify={notify} onDirtyChange={onDirtyChange}
    isOwner={isOwner} confirm={ask} confirmNode={dialog} />;
}
