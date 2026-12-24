import ConfirmDialog, { type Ask } from "~/components/ConfirmDialog.vue";
import PasswordDialog from "~/components/PasswordDialog.vue";

const dialog = useOverlay().create(ConfirmDialog);

export async function askConfirm(ask: Ask) {
  dialog.close(false);
  return (await dialog.open(ask)) === true;
}

const passwordDialog = useOverlay().create(PasswordDialog);

/** Not kept. null: closed without one. */
export async function askPassword(title: string): Promise<string | null> {
  return (await passwordDialog.open({ title })) ?? null;
}
