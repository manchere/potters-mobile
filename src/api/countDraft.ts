import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

// An usher's count for one Sunday while it's still being taken: kept on the
// phone at every tap, so locking the screen, switching apps or losing the
// connection never loses it. Dropped once the count is saved.
export interface CountDraft {
  attendance: number;
  offering: string;
  notes: string;
}

const isWeb = Platform.OS === "web";
const keyFor = (date: string) => `potters_portal_count_${date}`;

export async function loadCountDraft(date: string): Promise<CountDraft | null> {
  try {
    const raw = isWeb ? globalThis.localStorage?.getItem(keyFor(date)) : await SecureStore.getItemAsync(keyFor(date));
    return raw ? (JSON.parse(raw) as CountDraft) : null;
  } catch {
    return null;
  }
}

export async function saveCountDraft(date: string, draft: CountDraft): Promise<void> {
  try {
    const raw = JSON.stringify(draft);
    if (isWeb) {
      globalThis.localStorage?.setItem(keyFor(date), raw);
    } else {
      await SecureStore.setItemAsync(keyFor(date), raw);
    }
  } catch {
    // Not kept; the count on screen is still there.
  }
}

export async function clearCountDraft(date: string): Promise<void> {
  try {
    if (isWeb) {
      globalThis.localStorage?.removeItem(keyFor(date));
    } else {
      await SecureStore.deleteItemAsync(keyFor(date));
    }
  } catch {
    // Nothing to do.
  }
}
