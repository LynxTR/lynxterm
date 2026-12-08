export interface Password {
  id?: string;
  name: string;
  username: string;
  url: string;
  note: string;
  /** Only what's typed. Blank on save keeps the saved one. */
  password?: string;
  hasPassword?: boolean;
}

const passwords = ref<Password[]>([]);

export const usePasswords = () => ({ passwords, ...vaultList(passwords, "password") });
