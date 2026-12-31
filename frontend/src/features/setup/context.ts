import { createContext, useContext } from 'react';
import type { SetupStatus } from '../../api/setup';

export interface SetupValue {
  /** null: not loaded, or this user can't read it (no configuration.masters.view). */
  status: SetupStatus | null;
  refresh: () => void;
  /** Setup is known to be unfinished: billing menus are locked. */
  locked: boolean;
  /** The guide overlay: shown, or hidden with Escape until "Show the guide". */
  guideVisible: boolean;
  setGuideVisible: (v: boolean) => void;
}

const NONE: SetupValue = { status: null, refresh: () => undefined, locked: false, guideVisible: false, setGuideVisible: () => undefined };
export const SetupContext = createContext<SetupValue>(NONE);
export const useSetup = () => useContext(SetupContext);
