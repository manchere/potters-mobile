import { Ionicons } from "@expo/vector-icons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { api } from "../api/client";
import { clearCountDraft, loadCountDraft, saveCountDraft, type CountDraft } from "../api/countDraft";
import type { SundayRecord } from "../api/types";
import {
  addDays,
  eurosForInput,
  formatDate,
  formatEuros,
  formatShortDate,
  latestSunday,
  parseDate,
  parseEuros,
  toIsoDate,
} from "../format";
import type { RootStackParamList } from "../navigation";
import { radius, spacing, usePalette } from "../theme";
import { Banner, Button, Card, ListRow, Screen, SectionTitle, TextField } from "../ui";
import { confirmAction } from "../ui/confirm";

type Props = NativeStackScreenProps<RootStackParamList, "SundayCount">;

const EMPTY: CountDraft = { attendance: 0, offering: "", notes: "" };

const fromRecord = (record: SundayRecord | null): CountDraft =>
  record
    ? {
        attendance: record.attendance,
        offering: eurosForInput(record.offering_cents),
        notes: record.notes,
      }
    : EMPTY;

// For the Ushering team (and Admins): count who's in church on a Sunday
// with a big + button, and enter the offering. The
// count is kept on the phone at every tap until it's saved, so nothing is
// lost if the phone locks mid-service. Below: the last weeks' figures.
export default function SundayCountScreen({ route }: Props) {
  const palette = usePalette();
  const tint = palette.dark ? palette.accentText : palette.primary;
  const newest = toIsoDate(latestSunday());

  const [date, setDate] = useState(route.params?.date ?? newest);
  const [count, setCount] = useState<CountDraft>(EMPTY);
  const [saved, setSaved] = useState<SundayRecord | null>(null);
  // The count differs from what's saved (kept on the phone meanwhile).
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<SundayRecord[]>([]);
  const shownDate = useRef(date);

  const loadHistory = useCallback(() => {
    api.sundayRecords
      .list()
      .then(setHistory)
      .catch(() => setHistory([]));
  }, []);

  const load = useCallback(async (which: string) => {
    shownDate.current = which;
    setLoading(true);
    setError(null);
    setNotice(null);
    const draft = await loadCountDraft(which);
    try {
      const day = await api.sundayRecords.forDate(which);
      if (shownDate.current !== which) return;
      setSaved(day.record);
      setCount(draft ?? fromRecord(day.record));
      setDirty(draft !== null);
    } catch (err) {
      if (shownDate.current !== which) return;
      setSaved(null);
      setCount(draft ?? EMPTY);
      setDirty(draft !== null);
      setError(err instanceof Error ? err.message : "Couldn't load this Sunday.");
    } finally {
      if (shownDate.current === which) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(date);
  }, [date, load]);
  useEffect(loadHistory, [loadHistory]);

  const change = (next: CountDraft) => {
    setCount(next);
    setDirty(true);
    setNotice(null);
    saveCountDraft(date, next);
  };
  const bump = (by: number) => change({ ...count, attendance: Math.max(0, count.attendance + by) });

  const offeringCents = parseEuros(count.offering);
  const offeringError = Number.isNaN(offeringCents) ? "Type an amount like 245.50" : null;

  const save = async () => {
    if (offeringError) return;
    setSaving(true);
    setError(null);
    try {
      const record = await api.sundayRecords.save(date, {
        attendance: count.attendance,
        offering_cents: offeringCents,
        notes: count.notes.trim(),
      });
      await clearCountDraft(date);
      setSaved(record);
      setCount(fromRecord(record));
      setDirty(false);
      setNotice(`Saved: ${record.attendance} ${record.attendance === 1 ? "person" : "people"}, offering ${formatEuros(record.offering_cents)}.`);
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save. Your count is kept on this phone; try again.");
    } finally {
      setSaving(false);
    }
  };

  const undoChanges = async () => {
    const ok = await confirmAction(
      saved ? "Go back to the saved count?" : "Start the count again?",
      saved ? "The changes made on this phone will be lost." : "Every count for this Sunday goes back to 0.",
      saved ? "Go back" : "Start again",
    );
    if (!ok) return;
    await clearCountDraft(date);
    setCount(fromRecord(saved));
    setDirty(false);
  };

  const step = (weeks: number) => setDate(toIsoDate(addDays(parseDate(date), 7 * weeks)));

  const averages = history.length
    ? {
        people: Math.round(history.reduce((sum, r) => sum + r.attendance, 0) / history.length),
        offering: history.reduce((sum, r) => sum + (r.offering_cents ?? 0), 0),
      }
    : null;

  return (
    <Screen
      refreshing={false}
      onRefresh={() => {
        load(date);
        loadHistory();
      }}
    >
      <Card style={styles.dateCard}>
        <Pressable onPress={() => step(-1)} hitSlop={12} accessibilityLabel="Previous Sunday">
          <Ionicons name="chevron-back" size={24} color={tint} />
        </Pressable>
        <View style={{ flex: 1, alignItems: "center" }}>
          <Text style={[styles.dateText, { color: palette.strongText }]}>{formatDate(date)}</Text>
          <Text style={{ color: palette.mutedText, fontSize: 13 }}>
            {loading
              ? "Loading…"
              : dirty
                ? "Not saved yet: kept on this phone"
                : saved
                  ? `Saved${saved.recorded_by_name ? ` by ${saved.recorded_by_name}` : ""}`
                  : "Nothing recorded yet"}
          </Text>
        </View>
        <Pressable
          onPress={() => step(1)}
          disabled={date >= newest}
          hitSlop={12}
          accessibilityLabel="Next Sunday"
          style={{ opacity: date >= newest ? 0.3 : 1 }}
        >
          <Ionicons name="chevron-forward" size={24} color={tint} />
        </Pressable>
      </Card>

      {error ? <Banner tone="error">{error}</Banner> : null}
      {notice ? <Banner tone="success">{notice}</Banner> : null}

      <SectionTitle>Attendance</SectionTitle>
      <Card style={{ gap: spacing.sm, alignItems: "center" }}>
        <Text style={{ color: palette.mutedText }}>Everyone in church, visitors included</Text>
        <View style={styles.counterRow}>
          <Pressable
            onPress={() => bump(-1)}
            disabled={count.attendance === 0}
            accessibilityRole="button"
            accessibilityLabel="One person fewer"
            hitSlop={8}
            style={({ pressed }) => [
              styles.minus,
              { borderColor: palette.border, opacity: count.attendance === 0 ? 0.35 : pressed ? 0.6 : 1 },
            ]}
          >
            <Ionicons name="remove" size={26} color={palette.softText} />
          </Pressable>
          <TextInput
            value={String(count.attendance)}
            onChangeText={(text) => {
              const digits = text.replace(/\D/g, "");
              change({ ...count, attendance: digits === "" ? 0 : Math.min(99999, Number(digits)) });
            }}
            keyboardType="number-pad"
            selectTextOnFocus
            accessibilityLabel="Attendance"
            style={[styles.countInput, { color: palette.strongText, borderColor: palette.inputBorder, backgroundColor: palette.input }]}
          />
          <Pressable
            onPress={() => bump(1)}
            accessibilityRole="button"
            accessibilityLabel="One more person"
            style={({ pressed }) => [styles.plus, { backgroundColor: tint, opacity: pressed ? 0.75 : 1 }]}
          >
            <Ionicons name="add" size={44} color={palette.dark ? palette.background : palette.primaryText} />
          </Pressable>
        </View>
        <Text style={{ color: palette.faintText, fontSize: 12 }}>Tap + for each person, or type the number</Text>
      </Card>

      <SectionTitle>Offering</SectionTitle>
      <Card style={{ gap: spacing.md }}>
        <TextField
          label="Amount collected (€)"
          value={count.offering}
          onChangeText={(offering) => change({ ...count, offering })}
          keyboardType="decimal-pad"
          placeholder="e.g. 245.50"
          error={offeringError}
        />
        {offeringCents !== null && !offeringError ? (
          <Text style={{ color: palette.mutedText }}>{formatEuros(offeringCents)}</Text>
        ) : null}
        <TextField
          label="Notes (optional)"
          value={count.notes}
          onChangeText={(notes) => change({ ...count, notes })}
          placeholder="e.g. Baptism service, special offering for missions"
          multiline
        />
      </Card>

      <Button
        title={saving ? "Saving…" : saved && !dirty ? "Saved" : "Save count"}
        icon="checkmark"
        onPress={save}
        loading={saving}
        disabled={loading || !!offeringError || (!dirty && !!saved)}
      />
      {dirty ? <Button title={saved ? "Undo changes" : "Start again"} variant="ghost" onPress={undoChanges} /> : null}

      <SectionTitle>Recent Sundays</SectionTitle>
      {history.length === 0 ? (
        <Text style={{ color: palette.mutedText }}>No Sunday recorded in the last 12 weeks yet.</Text>
      ) : (
        <Card style={{ padding: 0, overflow: "hidden" }}>
          {averages ? (
            <View style={[styles.summary, { borderBottomColor: palette.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.summaryValue, { color: palette.strongText }]}>{averages.people}</Text>
                <Text style={{ color: palette.mutedText, fontSize: 12 }}>average attendance</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.summaryValue, { color: palette.strongText }]}>{formatEuros(averages.offering)}</Text>
                <Text style={{ color: palette.mutedText, fontSize: 12 }}>
                  offering over {history.length} {history.length === 1 ? "Sunday" : "Sundays"}
                </Text>
              </View>
            </View>
          ) : null}
          {history.map((record) => (
            <ListRow
              key={record.service_date}
              icon={record.service_date === date ? "radio-button-on" : "calendar-outline"}
              title={formatShortDate(record.service_date)}
              subtitle={record.notes || undefined}
              onPress={() => setDate(record.service_date)}
              right={
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={{ color: palette.strongText, fontWeight: "700" }}>
                    {record.attendance} {record.attendance === 1 ? "person" : "people"}
                  </Text>
                  <Text style={{ color: palette.mutedText, fontSize: 13 }}>{formatEuros(record.offering_cents)}</Text>
                </View>
              }
            />
          ))}
        </Card>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  dateCard: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  dateText: { fontSize: 17, fontWeight: "700" },
  counterRow: { flexDirection: "row", alignItems: "center", gap: spacing.lg, paddingVertical: spacing.sm },
  minus: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  countInput: {
    width: 120,
    height: 72,
    borderRadius: radius.md,
    borderWidth: 1,
    textAlign: "center",
    fontSize: 36,
    fontWeight: "800",
  },
  plus: { width: 88, height: 88, borderRadius: 44, alignItems: "center", justifyContent: "center" },
  summary: { flexDirection: "row", padding: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, gap: spacing.md },
  summaryValue: { fontSize: 20, fontWeight: "800" },
});
