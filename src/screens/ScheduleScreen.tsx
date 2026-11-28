import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useRoute, type RouteProp } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { api } from "../api/client";
import type { Duty, DutyInput, DutyType, Member, ScheduleDay } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { addDays, formatDate, relativeSunday, toIsoDate, upcomingSunday } from "../format";
import { useFocusLoad } from "../hooks/useFocusLoad";
import { useAppNavigation, type ScheduleView, type TabParamList } from "../navigation";
import { spacing, usePalette } from "../theme";
import { Badge, Banner, Button, Card, DutyPill, EmptyState, MemberBadge, Screen, Segmented, type IconName } from "../ui";
import { confirmAction } from "../ui/confirm";
import ScheduleBoard, { type BoardPayload, type BoardSlot, type BoardTarget } from "../ui/ScheduleBoard";
import MyDutiesView from "./MyDutiesView";
import ReportsView from "./ReportsView";
import { LIVE, onLiveChange, touchesAny } from "../api/live";

// The Schedule tab, three ways: one Sunday's whole line-up, the member's
// own upcoming duties, and (with the Reports "view" right) who did what on
// past Sundays. Other screens open a given view with
// navigate("Tabs", { screen: "Schedule", params: { view } }).
export default function ScheduleScreen() {
  const palette = usePalette();
  const { access } = useAuth();
  const route = useRoute<RouteProp<TabParamList, "Schedule">>();
  const [view, setView] = useState<ScheduleView>(route.params?.view ?? "sunday");
  useEffect(() => {
    if (route.params?.view) {
      setView(route.params.view);
    }
  }, [route.params]);

  const options: { key: ScheduleView; label: string; icon: IconName }[] = [
    { key: "sunday", label: "Sunday", icon: "people-outline" },
    { key: "mine", label: "My duties", icon: "person-outline" },
  ];
  if (access.sections.reports.view) {
    options.push({ key: "history", label: "History", icon: "time-outline" });
  }
  const shown = options.some((option) => option.key === view) ? view : "sunday";

  return (
    <View style={{ flex: 1, backgroundColor: palette.background }}>
      <View style={styles.switcher}>
        <Segmented options={options} value={shown} onChange={setView} />
      </View>
      <View style={{ flex: 1 }}>
        {shown === "sunday" ? <SundayView /> : shown === "mine" ? <MyDutiesView /> : <ReportsView />}
      </View>
    </View>
  );
}

// Schedule › Sunday: everyone serving on one Sunday, like the desktop
// Schedule tab: step a
// week at a time with the arrows. Admins can add a duty, or tap one to
// change who serves, the backup and the notes -- on upcoming Sundays only;
// past ones are read-only for everyone. "Fill with AI" (AiFillScreen)
// suggests people for the coming Sundays' empty duties.
//
// List / Month switches between a row per duty and the month grid
// (ui/ScheduleBoard), laid out like a rota sheet: a row per Sunday, a
// column per duty. An Admin fills several Sundays at once by dragging
// members from the tray into cells, between cells and slots (swapping with
// whoever is there) and back to the tray to take them off. Tapping a date
// picks that Sunday; "Delete Schedule" clears the Sunday picked.
function SundayView() {
  const navigation = useAppNavigation();
  const palette = usePalette();
  const { user, access } = useAuth();
  const thisSunday = toIsoDate(upcomingSunday());
  const today = toIsoDate(new Date());
  const [date, setDate] = useState(thisSunday);
  const { data, loading, refreshing, error, refresh } = useFocusLoad<ScheduleDay | null>(
    () => api.schedule.forDate(date),
    null,
    LIVE.schedule,
  );

  // A new Sunday was picked: load it (coming into view loads it already).
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    refresh();
  }, [date, refresh]);

  const step = (weeks: number) => setDate((current) => toIsoDate(addDays(new Date(`${current}T00:00:00`), weeks * 7)));
  const day = data?.date === date ? data : null;
  const canEdit = access.can_manage_schedule && (day?.editable ?? date >= today);
  const tint = palette.dark ? palette.accentText : palette.primary;

  const openDuty = (duty?: Duty) => navigation.navigate("DutyEdit", { date, duty });

  const [layout, setLayoutState] = useState<"list" | "month">(rememberedLayout);
  const setLayout = (next: "list" | "month") => {
    rememberedLayout = next;
    setLayoutState(next);
  };
  const [dutyTypes, setDutyTypes] = useState<DutyType[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // The month the grid shows ("YYYY-MM"): the picked Sunday's, or wherever
  // the month arrows went.
  const [month, setMonth] = useState(date.slice(0, 7));
  useEffect(() => setMonth(date.slice(0, 7)), [date]);
  const monthSundays = useMemo(() => sundaysIn(month), [month]);
  const [monthDays, setMonthDays] = useState<ScheduleDay[] | null>(null);
  const loadMonth = useCallback(async () => {
    if (layout !== "month") return;
    try {
      const days = await Promise.all(monthSundays.map((sunday) => api.schedule.forDate(sunday)));
      setMonthDays(days);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Couldn't load the month.");
    }
  }, [layout, monthSundays]);
  useFocusEffect(
    useCallback(() => {
      loadMonth();
      return onLiveChange((changed) => {
        if (touchesAny(changed, LIVE.schedule)) {
          loadMonth();
        }
      });
    }, [loadMonth]),
  );
  const stepMonth = (months: number) => {
    const first = new Date(`${month}-01T00:00:00`);
    first.setMonth(first.getMonth() + months);
    setMonth(toIsoDate(first).slice(0, 7));
  };

  // The grid's columns and member tray, once an Admin opens it.
  useEffect(() => {
    if (layout !== "month" || !access.can_manage_schedule || dutyTypes.length > 0) return;
    Promise.all([api.dutyTypes.list(), api.members.list()])
      .then(([types, people]) => {
        setDutyTypes(types);
        setMembers(people.sort((a, b) => a.name.localeCompare(b.name)));
      })
      .catch((err) => setActionError(err instanceof Error ? err.message : "Couldn't load duties and members."));
  }, [layout, access.can_manage_schedule, dutyTypes.length]);

  // Runs a schedule change, then reloads what's on screen.
  const change = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await work();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Couldn't change the schedule.");
    } finally {
      setBusy(false);
      refresh();
      loadMonth();
    }
  };

  // What a drop on the grid means -- the same rules as the desktop board.
  const applyDrop = (payload: BoardPayload, target: BoardTarget) => {
    if (!access.can_manage_schedule || busy) return;
    const duties = monthDays?.flatMap((d) => d.duties) ?? [];
    const nameOf = (id: number | null) => members.find((member) => member.id === id)?.name ?? payload.name;
    const source = payload.fromDutyId !== null ? duties.find((duty) => duty.id === payload.fromDutyId) : undefined;
    const fromSlot = payload.fromSlot;

    if (target.kind === "tray") {
      // Off the slot: a backup just goes; a serving member's backup steps
      // up, or the duty goes if there's none.
      if (!source || !fromSlot) return;
      if (fromSlot === "backup") {
        change(() => api.duties.update(source.id, { ...toInput(source), support_member_id: null }));
      } else if (source.support_member_id !== null) {
        change(() =>
          api.duties.update(source.id, { ...toInput(source), member_id: source.support_member_id, support_member_id: null }),
        );
      } else {
        change(() => api.duties.remove(source.id));
      }
      return;
    }

    if (target.kind === "cell") {
      if (target.date < today) return;
      const onThatDay = duties.filter((duty) => duty.service_date === target.date);
      if (onThatDay.some((duty) => duty.duty_type_id === target.dutyTypeId && duty.member_id === payload.memberId)) {
        const type = dutyTypes.find((t) => t.id === target.dutyTypeId);
        setActionError(`${payload.name} already has ${type?.name ?? "that duty"} on ${formatDate(target.date)}.`);
        return;
      }
      change(async () => {
        if (source && fromSlot === "serving") {
          // The whole duty moves (to this duty and Sunday), backup and
          // notes with it.
          await api.duties.update(source.id, { ...toInput(source), duty_type_id: target.dutyTypeId, service_date: target.date });
          return;
        }
        // Fill a duty of this type with nobody serving, if there is one.
        const unfilled = onThatDay.find(
          (duty) =>
            duty.duty_type_id === target.dutyTypeId && duty.member_id === null && duty.support_member_id !== payload.memberId,
        );
        if (unfilled) {
          await api.duties.update(unfilled.id, { ...toInput(unfilled), member_id: payload.memberId });
        } else {
          await api.duties.create({
            duty_type_id: target.dutyTypeId,
            service_date: target.date,
            member_id: payload.memberId,
            support_member_id: null,
            notes: "",
          });
        }
        if (source && fromSlot === "backup") {
          await api.duties.update(source.id, { ...toInput(source), support_member_id: null });
        }
      });
      return;
    }

    const targetDuty = duties.find((duty) => duty.id === target.dutyId);
    if (!targetDuty) return;
    // Within one duty: serving and backup trade places.
    if (source && source.id === targetDuty.id) {
      change(() =>
        api.duties.update(source.id, {
          ...toInput(source),
          member_id: source.support_member_id,
          support_member_id: source.member_id,
        }),
      );
      return;
    }
    // Whoever was in the slot swaps into the one the member came from (or,
    // from the tray, just steps aside).
    const displaced = slotMember(targetDuty, target.slot);
    const updatedTarget = withSlot(toInput(targetDuty), target.slot, payload.memberId);
    if (isOwnBackup(updatedTarget)) {
      setActionError(`${payload.name} can't be their own backup.`);
      return;
    }
    const updatedSource = source && fromSlot ? withSlot(toInput(source), fromSlot, displaced) : null;
    if (updatedSource && isOwnBackup(updatedSource)) {
      setActionError(`${nameOf(displaced)} can't be their own backup.`);
      return;
    }
    change(async () => {
      await api.duties.update(targetDuty.id, updatedTarget);
      if (source && updatedSource) {
        // A duty left with nobody at all on it goes.
        if (updatedSource.member_id === null && updatedSource.support_member_id === null) {
          await api.duties.remove(source.id);
        } else {
          await api.duties.update(source.id, updatedSource);
        }
      }
    });
  };

  const deleteSchedule = async () => {
    if (!day || day.duties.length === 0) return;
    const ok = await confirmAction(
      "Delete this Sunday's schedule?",
      `All ${day.duties.length} duties on ${formatDate(date)} come off, along with any time-off requests sent for them.`,
      "Delete",
    );
    if (!ok) return;
    change(() => Promise.all(day.duties.map((duty) => api.duties.remove(duty.id))));
  };

  const monthName = new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });

  return (
    <Screen
      refreshing={refreshing}
      onRefresh={() => {
        refresh();
        loadMonth();
      }}
      scrollEnabled={!dragActive}
    >
      <Segmented
        options={[
          { key: "list", label: "List", icon: "list-outline" },
          { key: "month", label: "Month", icon: "grid-outline" },
        ]}
        value={layout}
        onChange={setLayout}
      />

      {layout === "list" ? (
        <Card style={styles.dateCard}>
          <Pressable onPress={() => step(-1)} hitSlop={12} accessibilityLabel="Previous Sunday">
            <Ionicons name="chevron-back" size={24} color={tint} />
          </Pressable>
          <View style={{ flex: 1, alignItems: "center", gap: 2 }}>
            <Text style={[styles.date, { color: palette.strongText }]}>{formatDate(date)}</Text>
            <Text style={{ color: palette.mutedText, fontSize: 13 }}>
              {date < thisSunday ? "Past Sunday" : relativeSunday(date)}
            </Text>
          </View>
          <Pressable onPress={() => step(1)} hitSlop={12} accessibilityLabel="Next Sunday">
            <Ionicons name="chevron-forward" size={24} color={tint} />
          </Pressable>
        </Card>
      ) : (
        <Card style={styles.dateCard}>
          <Pressable onPress={() => stepMonth(-1)} hitSlop={12} accessibilityLabel="Previous month">
            <Ionicons name="chevron-back" size={24} color={tint} />
          </Pressable>
          <View style={{ flex: 1, alignItems: "center", gap: 2 }}>
            <Text style={[styles.date, { color: palette.strongText }]}>{monthName}</Text>
            <Text style={{ color: palette.mutedText, fontSize: 13 }}>
              Picked: {formatDate(date)} · tap a date to pick it
            </Text>
          </View>
          <Pressable onPress={() => stepMonth(1)} hitSlop={12} accessibilityLabel="Next month">
            <Ionicons name="chevron-forward" size={24} color={tint} />
          </Pressable>
        </Card>
      )}
      {layout === "list" && date !== thisSunday ? (
        <Button title="Back to this Sunday" variant="ghost" icon="return-up-back-outline" onPress={() => setDate(thisSunday)} />
      ) : null}

      {error ? <Banner tone="error">{error}</Banner> : null}
      {actionError ? <Banner tone="error">{actionError}</Banner> : null}
      {layout === "list" && day && !day.editable && access.can_manage_schedule ? (
        <Banner tone="info" icon="lock-closed">This Sunday has passed, so its schedule can't be changed.</Banner>
      ) : null}

      {canEdit && layout === "list" ? <Button title="Add Duty" icon="add" onPress={() => openDuty()} /> : null}
      {access.can_manage_schedule ? (
        <Button
          title="Fill Upcoming Sundays with AI"
          icon="sparkles-outline"
          variant="secondary"
          onPress={() => navigation.navigate("AiFill")}
        />
      ) : null}

      {layout === "month" ? (
        monthDays ? (
          <ScheduleBoard
            dates={monthSundays}
            duties={monthDays.flatMap((d) => d.duties)}
            columns={dutyTypes}
            members={members}
            editable={access.can_manage_schedule && dutyTypes.length > 0}
            editableFrom={today}
            highlightDate={date}
            highlightMemberId={user?.id}
            onDrop={applyDrop}
            onDragActiveChange={setDragActive}
            onDatePress={setDate}
          />
        ) : (
          <Text style={{ color: palette.mutedText, textAlign: "center" }}>Loading…</Text>
        )
      ) : null}
      {busy ? <Text style={{ color: palette.mutedText, textAlign: "center" }}>Saving…</Text> : null}
      {canEdit && day && day.duties.length > 0 ? (
        <Button
          title={layout === "month" ? `Delete Schedule for ${formatDate(date)}` : "Delete Schedule"}
          icon="trash-outline"
          variant="danger"
          onPress={deleteSchedule}
          disabled={busy}
        />
      ) : null}

      {day && layout === "list" && day.duties.length > 0
        ? day.duties.map((duty) => (
            <ScheduleRow
              key={duty.id}
              duty={duty}
              myId={user?.id ?? -1}
              onPress={canEdit ? () => openDuty(duty) : undefined}
            />
          ))
        : null}
      {layout === "list" && day && day.duties.length === 0 ? (
        <EmptyState
          icon="calendar-outline"
          title="No one scheduled yet"
          message={canEdit ? "Add the first duty for this Sunday." : "Check back once an Admin has made the schedule."}
        />
      ) : null}
      {layout === "list" && !day && loading ? (
        <Text style={{ color: palette.mutedText, textAlign: "center" }}>Loading…</Text>
      ) : null}
    </Screen>
  );
}

// List or Month, kept while the app is open.
let rememberedLayout: "list" | "month" = "list";

// Every Sunday in month ("YYYY-MM"), as "YYYY-MM-DD".
function sundaysIn(month: string): string[] {
  const day = new Date(`${month}-01T00:00:00`);
  day.setDate(day.getDate() + ((7 - day.getDay()) % 7));
  const sundays: string[] = [];
  while (toIsoDate(day).slice(0, 7) === month) {
    sundays.push(toIsoDate(day));
    day.setDate(day.getDate() + 7);
  }
  return sundays;
}

function toInput(duty: Duty): DutyInput {
  return {
    duty_type_id: duty.duty_type_id,
    service_date: duty.service_date,
    member_id: duty.member_id,
    support_member_id: duty.support_member_id,
    notes: duty.notes,
  };
}

function slotMember(duty: Duty, slot: BoardSlot): number | null {
  return slot === "backup" ? duty.support_member_id : duty.member_id;
}

function withSlot(input: DutyInput, slot: BoardSlot, memberId: number | null): DutyInput {
  return slot === "backup" ? { ...input, support_member_id: memberId } : { ...input, member_id: memberId };
}

function isOwnBackup(input: DutyInput): boolean {
  return input.member_id !== null && input.member_id === input.support_member_id;
}

function ScheduleRow({ duty, myId, onPress }: { duty: Duty; myId: number; onPress?: () => void }) {
  const palette = usePalette();
  const mine = duty.member_id === myId || duty.support_member_id === myId;
  return (
    <Card onPress={onPress} accent={mine ? (palette.dark ? palette.accentText : palette.primary) : undefined}>
      <View style={styles.top}>
        <DutyPill icon={duty.duty_type_icon} name={duty.duty_type_name} />
        {mine ? <Badge label="You" color={palette.dark ? palette.accentText : palette.primary} /> : null}
      </View>
      <View style={styles.person}>
        {duty.member_name ? (
          <MemberBadge name={duty.member_name} color={duty.member_color} size={36} />
        ) : (
          <View style={[styles.nobody, { borderColor: palette.inputBorder }]} />
        )}
        <View style={{ flex: 1 }}>
          <Text
            style={[styles.name, { color: duty.member_name ? palette.strongText : palette.accentText }]}
            numberOfLines={1}
          >
            {duty.member_name ?? ""}
          </Text>
          {duty.support_member_name ? (
            <Text style={{ color: palette.mutedText, fontSize: 13 }} numberOfLines={1}>
              {duty.support_member_name}
            </Text>
          ) : null}
        </View>
        {onPress ? <Ionicons name="create-outline" size={20} color={palette.faintText} /> : null}
      </View>
      {duty.notes ? <Text style={[styles.notes, { color: palette.mutedText }]}>{duty.notes}</Text> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  switcher: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  dateCard: { flexDirection: "row", alignItems: "center", paddingVertical: spacing.md },
  date: { fontSize: 18, fontWeight: "700" },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  person: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  nobody: { width: 36, height: 36, borderRadius: 18, borderWidth: 1.5, borderStyle: "dashed" },
  name: { fontSize: 16, fontWeight: "700" },
  notes: { fontSize: 13, fontStyle: "italic" },
});
