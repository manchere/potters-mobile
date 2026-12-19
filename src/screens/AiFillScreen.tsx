import { Ionicons } from "@expo/vector-icons";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { api } from "../api/client";
import type { AiFillResult, DutyType } from "../api/types";
import { addDays, formatDate, toIsoDate, upcomingSunday } from "../format";
import type { RootStackParamList } from "../navigation";
import { spacing, usePalette } from "../theme";
import { Banner, Button, Card, DutyPill, MemberBadge, Screen, SectionTitle, TextField } from "../ui";

type Props = NativeStackScreenProps<RootStackParamList, "AiFill">;

// Same range as the desktop and the server (POST /api/schedule/ai-fill).
const MIN_SUNDAYS = 1;
const MAX_SUNDAYS = 12;

// Admins only (Schedule > Fill with AI), like the desktop's: suggests who
// serves on the empty duties of the next few Sundays, from who usually
// does each duty and who marked themselves away. Duties already on the
// schedule stay as they are. Nothing is saved until "Add" -- untick any
// suggestion first to leave it out.
export default function AiFillScreen({ navigation }: Props) {
  const palette = usePalette();
  const tint = palette.dark ? palette.accentText : palette.primary;
  const [weeks, setWeeks] = useState(4);
  const [dutyTypes, setDutyTypes] = useState<DutyType[]>([]);
  const [skippedTypes, setSkippedTypes] = useState<Set<number>>(new Set());
  const [instructions, setInstructions] = useState("");
  const [result, setResult] = useState<AiFillResult | null>(null);
  // Indexes into result.proposals the Admin unticked.
  const [unticked, setUnticked] = useState<Set<number>>(new Set());
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.dutyTypes
      .list()
      .then((types) => setDutyTypes(types.sort((a, b) => a.name.localeCompare(b.name))))
      .catch((err) => setError(err instanceof Error ? err.message : "Couldn't load the duties."));
  }, []);

  const toggle = (set: Set<number>, value: number) => {
    const next = new Set(set);
    if (next.has(value)) {
      next.delete(value);
    } else {
      next.add(value);
    }
    return next;
  };

  const suggest = async () => {
    const chosen = dutyTypes.filter((type) => !skippedTypes.has(type.id)).map((type) => type.id);
    if (chosen.length === 0) {
      setError("Pick at least one duty to fill.");
      return;
    }
    setAsking(true);
    setError(null);
    setResult(null);
    setUnticked(new Set());
    try {
      setResult(await api.schedule.aiFill({ sundays: weeks, duty_type_ids: chosen, instructions: instructions.trim() }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't get suggestions.");
    } finally {
      setAsking(false);
    }
  };

  const kept = result ? result.proposals.filter((_, index) => !unticked.has(index)) : [];

  const add = async () => {
    setSaving(true);
    setError(null);
    let added = 0;
    try {
      for (const proposal of kept) {
        await api.duties.create({
          duty_type_id: proposal.duty_type_id,
          service_date: proposal.service_date,
          member_id: proposal.member_id,
          support_member_id: proposal.support_member_id,
          notes: "",
        });
        added += 1;
      }
      navigation.goBack();
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Couldn't add the duties.";
      setError(added > 0 ? `Added ${added} of ${kept.length}, then: ${reason}` : reason);
      setSaving(false);
    }
  };

  // Each Sunday's suggestions, then its unfilled duties.
  const dates = result
    ? [...new Set([...result.proposals.map((p) => p.service_date), ...result.unfilled.map((u) => u.service_date)])].sort()
    : [];

  return (
    <Screen>
      <Text style={{ color: palette.mutedText }}>
        Suggests who serves on the empty duties of the coming Sundays, from who usually does each duty and who marked
        themselves away. Duties already scheduled stay as they are.
      </Text>

      <SectionTitle>Fill the next</SectionTitle>
      <Card style={styles.stepper}>
        <StepButton
          icon="remove"
          label="One Sunday fewer"
          disabled={weeks <= MIN_SUNDAYS}
          onPress={() => setWeeks((n) => Math.max(MIN_SUNDAYS, n - 1))}
        />
        <View style={{ flex: 1, alignItems: "center" }}>
          <Text style={[styles.stepperCount, { color: palette.strongText }]}>
            {weeks} {weeks === 1 ? "Sunday" : "Sundays"}
          </Text>
          <Text style={{ color: palette.mutedText, fontSize: 13 }}>
            {weeks === 1 ? "" : `${formatDate(toIsoDate(upcomingSunday()))} – `}
            {formatDate(toIsoDate(addDays(upcomingSunday(), 7 * (weeks - 1))))}
          </Text>
        </View>
        <StepButton
          icon="add"
          label="One Sunday more"
          disabled={weeks >= MAX_SUNDAYS}
          onPress={() => setWeeks((n) => Math.min(MAX_SUNDAYS, n + 1))}
        />
      </Card>

      <SectionTitle>Duties</SectionTitle>
      <View style={styles.chips}>
        {dutyTypes.map((type) => {
          const on = !skippedTypes.has(type.id);
          return (
            <Pressable
              key={type.id}
              onPress={() => setSkippedTypes((current) => toggle(current, type.id))}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
              style={{ opacity: on ? 1 : 0.4 }}
            >
              <DutyPill icon={type.icon} name={type.name} />
            </Pressable>
          );
        })}
      </View>

      <TextField
        label="Notes for the AI (optional)"
        placeholder='e.g. "Grace leads worship every Sunday in November"'
        value={instructions}
        onChangeText={setInstructions}
        multiline
      />
      <Button
        title={result ? "Suggest Again" : "Suggest"}
        icon="sparkles-outline"
        variant={result ? "secondary" : "primary"}
        loading={asking}
        onPress={suggest}
      />
      {asking ? (
        <Text style={{ color: palette.mutedText, textAlign: "center" }}>Asking the AI… this can take up to a minute.</Text>
      ) : null}
      {error ? <Banner tone="error">{error}</Banner> : null}

      {result && dates.length === 0 ? (
        <Banner tone="info">Those duties are already filled on every one of those Sundays.</Banner>
      ) : null}

      {dates.map((date) => (
        <View key={date} style={{ gap: spacing.sm }}>
          <SectionTitle>{formatDate(date)}</SectionTitle>
          {result!.proposals.map((proposal, index) =>
            proposal.service_date !== date ? null : (
              <Card key={index} onPress={() => setUnticked((current) => toggle(current, index))}>
                <View style={[styles.row, { opacity: unticked.has(index) ? 0.45 : 1 }]}>
                  <Ionicons
                    name={unticked.has(index) ? "square-outline" : "checkbox"}
                    size={22}
                    color={tint}
                  />
                  <View style={{ flex: 1, gap: spacing.xs }}>
                    <DutyPill icon={proposal.duty_type_icon} name={proposal.duty_type_name} />
                    <View style={styles.row}>
                      <MemberBadge name={proposal.member_name ?? "?"} color={proposal.member_color} size={28} />
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.name, { color: palette.strongText }]} numberOfLines={1}>
                          {proposal.member_name}
                        </Text>
                        {proposal.support_member_name ? (
                          <Text style={{ color: palette.mutedText, fontSize: 13 }} numberOfLines={1}>
                            {proposal.support_member_name}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  </View>
                </View>
              </Card>
            ),
          )}
          {result!.unfilled
            .filter((slot) => slot.service_date === date)
            .map((slot) => (
              <Text key={slot.duty_type_id} style={{ color: palette.mutedText }}>
                {slot.duty_type_icon} {slot.duty_type_name}: nobody suitable is free
              </Text>
            ))}
        </View>
      ))}

      {result && result.proposals.length > 0 ? (
        <Button
          title={kept.length === 1 ? "Add 1 Duty" : `Add ${kept.length} Duties`}
          icon="checkmark"
          disabled={kept.length === 0}
          loading={saving}
          onPress={add}
        />
      ) : null}
    </Screen>
  );
}

// A round − / + button for the Sundays stepper.
function StepButton({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: "add" | "remove";
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const palette = usePalette();
  const tint = palette.dark ? palette.accentText : palette.primary;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      style={({ pressed }) => [
        styles.stepButton,
        { borderColor: disabled ? palette.border : tint, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 },
      ]}
    >
      <Ionicons name={icon} size={22} color={disabled ? palette.faintText : tint} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  stepper: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  stepperCount: { fontSize: 20, fontWeight: "800" },
  stepButton: { width: 44, height: 44, borderRadius: 22, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  name: { fontSize: 15, fontWeight: "700" },
});
