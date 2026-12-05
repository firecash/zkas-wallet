import { create } from "zustand";
import { currentTheme, setTheme as applyTheme, type Theme } from "../theme";

interface SettingsStore {
  theme: Theme;
  daemonUrl: string;
  nodeMode: "remote" | "custom" | "local";

  setTheme: (t: Theme) => void;
  setDaemonUrl: (url: string) => void;
  setNodeMode: (mode: "remote" | "custom" | "local") => void;
}

export const useSettingsStore = create<SettingsStore>((set) => ({
  theme: currentTheme(),
  daemonUrl: "",
  nodeMode: "remote",

  setTheme: (t) => {
    applyTheme(t);
    set({ theme: t });
  },
  setDaemonUrl: (url) => set({ daemonUrl: url }),
  setNodeMode: (mode) => set({ nodeMode: mode }),
}));
