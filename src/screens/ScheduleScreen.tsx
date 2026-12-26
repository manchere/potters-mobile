import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useRoute, type RouteProp } from "@react-navigation/native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { api } from "../api/client";
import type { Duty, DutyInput, DutyType, Member, ScheduleDay } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { addDays, formatDate, relativeSunday, toIsoDate, upcomingSunday } from "../format";
import { useFocusLoad } from "../hooks/useFocusLoad";
import { useAppNavigation, type ScheduleView, type TabParamList } from "../navigation";
import { spacing, usePalette } from "../theme";
import { Banner, Button, Card, EmptyState, Screen, Segmented, type IconName } from "../ui";
import { confirmAction } from "../ui/confirm";
import ScheduleBoard, { type BoardPayload, type BoardTarget } from "../ui/ScheduleBoard";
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
// change who serves and the notes -- on upcoming Sundays only; past ones
// are read-only for everyone. "Fill with AI" (AiFillScreen) suggests
// people for the coming Sundays' empty duties.
//
// One Sunday / Several Sundays switches between the Sunday's lists -- one per duty, a
// card per person (ui/ScheduleBoard, variant "lists") -- and the month board
// (ui/ScheduleBoard): a row per Sunday, a column per duty, people as
// cards. An Admin fills several Sundays at once by dragging people from
// the tray into cells, onto someone (swapping) and back to the tray to
// take them off. Those moves are a draft: they change only what's on
// screen until "Save changes" sends them all to the server at once
// ("Discard" drops them). Tapping a date picks that Sunday; "Delete
// Schedule" clears the Sunday picked.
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

  const step = async (weeks: number) => {
    const next = toIsoDate(addDays(new Date(`${date}T00:00:00`), weeks * 7));
    if (next.slice(0, 7) !== date.slice(0, 7) && savedDraft && draftOps(savedDraft).length > 0) {
      if (!(await confirmAction("Discard your changes?", "The moves you haven't saved on this month will be lost.", "Discard"))) return;
      savedDraft = null;
      setDraftState(null);
    }
    setDate(next);
  };
  const day = data?.date === date ? data : null;
  const canEdit = access.can_manage_schedule && (day?.editable ?? date >= today);
  const tint = palette.dark ? palette.accentText : palette.primary;

  const openDuty = (duty?: Duty) => navigation.navigate("DutyEdit", { date: duty?.service_date ?? date, duty });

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
  const [notice, setNotice] = useState<string | null>(null);

  // The month the grid shows ("YYYY-MM"): the picked Sunday's, or wherever
  // the month arrows went.
  const [month, setMonth] = useState(date.slice(0, 7));
  useEffect(() => setMonth(date.slice(0, 7)), [date]);
  const monthSundays = useMemo(() => sundaysIn(month), [month]);
  const [monthDays, setMonthDays] = useState<ScheduleDay[] | null>(null);
  const loadMonth = useCallback(async () => {
    try {
      const days = await Promise.all(monthSundays.map((sunday) => api.schedule.forDate(sunday)));
      setMonthDays(days);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Couldn't load the month.");
    }
  }, [monthSundays]);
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
  // The month board's unsaved moves (see Draft). Kept outside the screen
  // too, so switching to My duties or History and back doesn't lose them.
  const [draft, setDraftState] = useState<Draft | null>(() => (savedDraft?.month === month ? savedDraft : null));
  const setDraft = (next: Draft | null) => {
    savedDraft = next;
    setDraftState(next);
  };
  // A draft belongs to its month: moving to another one drops it (the
  // arrows ask first when it has unsaved moves).
  useEffect(() => {
    if (savedDraft && savedDraft.month !== month) {
      savedDraft = null;
      setDraftState(null);
    }
  }, [month]);
  const ops = useMemo(() => (draft ? draftOps(draft) : []), [draft]);
  const dirty = ops.length > 0;
  const changedDutyIds = useMemo(
    () => new Set(ops.filter((op) => op.kind !== "remove").map((op) => (op.kind === "create" ? op.tempId : op.id))),
    [ops],
  );
  // What the board shows: the draft while there is one, else the server's.
  const monthReady = !!monthDays && monthDays[0]?.date.slice(0, 7) === month;
  const shownDuties = draft?.duties ?? (monthReady ? monthDays!.flatMap((d) => d.duties) : []);
  // The Sunday view's duties: the month's (draft included) once loaded.
  const sundayDuties = monthReady ? shownDuties.filter((duty) => duty.service_date === date) : (day?.duties ?? []);

  // Leaving the web page with unsaved moves asks first.
  useEffect(() => {
    if (Platform.OS !== "web" || !dirty || typeof window === "undefined") return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const stepMonth = async (months: number) => {
    if (dirty && !(await confirmAction("Discard your changes?", "The moves you haven't saved on this month will be lost.", "Discard"))) {
      return;
    }
    setDraft(null);
    const first = new Date(`${month}-01T00:00:00`);
    first.setMonth(first.getMonth() + months);
    setMonth(toIsoDate(first).slice(0, 7));
  };

  // The duties (lists / columns) and the member tray, for an Admin.
  useEffect(() => {
    if (!access.can_manage_schedule || dutyTypes.length > 0) return;
    Promise.all([api.dutyTypes.list(), api.members.list()])
      .then(([types, people]) => {
        setDutyTypes(types);
        setMembers(people.sort((a, b) => a.name.localeCompare(b.name)));
      })
      .catch((err) => setActionError(err instanceof Error ? err.message : "Couldn't load duties and members."));
  }, [access.can_manage_schedule, dutyTypes.length]);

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

  // What a drop on the board means -- the same rules as the desktop board.
  // It changes only the draft; nothing is sent until "Save changes".
  const applyDrop = (payload: BoardPayload, target: BoardTarget) => {
    if (!access.can_manage_schedule || busy || !monthReady) return;
    const base = draft ?? startDraft(month, shownDuties);
    const duties = base.duties.map((duty) => ({ ...duty }));
    const touched = new Set(base.touched);
    const member = members.find((m) => m.id === payload.memberId);
    const person = { member_id: payload.memberId, member_name: member?.name ?? payload.name, member_color: member?.color ?? payload.color ?? null };
    const source = payload.fromDutyId !== null ? duties.find((duty) => duty.id === payload.fromDutyId) : undefined;
    const typeName = (id: number) => dutyTypes.find((t) => t.id === id)?.name ?? "that duty";
    // Someone already on that duty that Sunday (other than the duties given).
    const alreadyOn = (memberId: number, typeId: number, date: string, except: number[]) =>
      duties.some((d) => d.member_id === memberId && d.duty_type_id === typeId && d.service_date === date && !except.includes(d.id));
    const remove = (id: number) => {
      const index = duties.findIndex((d) => d.id === id);
      if (index >= 0) duties.splice(index, 1);
      touched.add(id);
    };
    const commit = () => {
      setActionError(null);
      setNotice(null);
      setDraft({ ...base, duties, touched: [...touched] });
    };

    if (target.kind === "tray") {
      // Off the board: the duty goes.
      if (!source) return;
      remove(source.id);
      commit();
      return;
    }

    if (target.kind === "cell") {
      if (target.date < today) return;
      if (alreadyOn(payload.memberId, target.dutyTypeId, target.date, source ? [source.id] : [])) {
        setActionError(`${payload.name} already has ${typeName(target.dutyTypeId)} on ${formatDate(target.date)}.`);
        return;
      }
      const type = dutyTypes.find((t) => t.id === target.dutyTypeId);
      if (source) {
        // The duty moves to this duty and Sunday, notes with it.
        Object.assign(source, {
          duty_type_id: target.dutyTypeId,
          duty_type_name: type?.name ?? source.duty_type_name,
          duty_type_icon: type?.icon ?? source.duty_type_icon,
          service_date: target.date,
        });
        touched.add(source.id);
      } else {
        // Fill a duty of this type with nobody on it, if there is one.
        const unfilled = duties.find((d) => d.duty_type_id === target.dutyTypeId && d.service_date === target.date && d.member_id === null);
        if (unfilled) {
          Object.assign(unfilled, person);
          touched.add(unfilled.id);
        } else {
          const tempId = nextTempId--;
          duties.push({
            id: tempId,
            duty_type_id: target.dutyTypeId,
            duty_type_name: type?.name ?? "",
            duty_type_icon: type?.icon ?? "",
            service_date: target.date,
            support_member_id: null,
            notes: "",
            ...person,
          });
          touched.add(tempId);
        }
      }
      commit();
      return;
    }

    // Onto someone's card (or an empty one): they swap places -- whoever
    // was there takes the place the person came from.
    const targetDuty = duties.find((duty) => duty.id === target.dutyId);
    if (!targetDuty) return;
    const except = [targetDuty.id, ...(source ? [source.id] : [])];
    if (alreadyOn(payload.memberId, targetDuty.duty_type_id, targetDuty.service_date, except)) {
      setActionError(`${payload.name} already has ${typeName(targetDuty.duty_type_id)} on ${formatDate(targetDuty.service_date)}.`);
      return;
    }
    const displaced = targetDuty.member_id;
    if (source && displaced !== null && alreadyOn(displaced, source.duty_type_id, source.service_date, except)) {
      setActionError(`${targetDuty.member_name} already has ${typeName(source.duty_type_id)} on ${formatDate(source.service_date)}.`);
      return;
    }
    const displacedPerson = { member_id: targetDuty.member_id, member_name: targetDuty.member_name, member_color: targetDuty.member_color };
    Object.assign(targetDuty, person);
    touched.add(targetDuty.id);
    if (source) {
      if (displaced === null) {
        remove(source.id); // left with nobody on it
      } else {
        Object.assign(source, displacedPerson);
        touched.add(source.id);
      }
    }
    commit();
  };

  // Sends every unsaved move to the server at once, then reloads.
  const saveDraft = async () => {
    if (!draft || ops.length === 0) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    const results = await Promise.allSettled(
      ops.map((op) =>
        op.kind === "create"
          ? api.duties.create(op.input)
          : op.kind === "update"
            ? api.duties.update(op.id, op.input)
            : api.duties.remove(op.id),
      ),
    );
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    setDraft(null);
    setBusy(false);
    refresh();
    await loadMonth();
    if (failed.length > 0) {
      const reason = failed[0].reason instanceof Error ? failed[0].reason.message : "Something went wrong.";
      setActionError(
        `${failed.length} of ${ops.length} changes couldn't be saved (${reason}). The board shows what was saved -- redo the rest.`,
      );
    } else {
      setNotice(`${ops.length} ${ops.length === 1 ? "change" : "changes"} saved.`);
    }
  };

  const discardDraft = async () => {
    if (!(await confirmAction("Discard your changes?", "The moves you haven't saved will be undone.", "Discard"))) return;
    setDraft(null);
    setActionError(null);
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

  const monthName = new Date(`${month}-01T00:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

  return (
    <View style={{ flex: 1 }}>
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
          { key: "list", label: "One Sunday", icon: "today-outline" },
          { key: "month", label: "Several Sundays", icon: "albums-outline" },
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
      {notice ? <Banner tone="success">{notice}</Banner> : null}
      {dirty && layout === "list" ? (
        <Banner tone="info" icon="create-outline">
          Save or discard your moves to edit or add duties one at a time.
        </Banner>
      ) : null}
      {layout === "list" && day && !day.editable && access.can_manage_schedule ? (
        <Banner tone="info" icon="lock-closed">This Sunday has passed, so its schedule can't be changed.</Banner>
      ) : null}

      {canEdit && layout === "list" && !dirty ? <Button title="Add Duty" icon="add" onPress={() => openDuty()} /> : null}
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
            duties={shownDuties}
            changedDutyIds={changedDutyIds}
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
      {canEdit && day && day.duties.length > 0 ? (
        <Button
          title={layout === "month" ? `Delete Schedule for ${formatDate(date)}` : "Delete Schedule"}
          icon="trash-outline"
          variant="danger"
          onPress={deleteSchedule}
          disabled={busy || dirty}
        />
      ) : null}

      {layout === "list" && day && (sundayDuties.length > 0 || dutyTypes.length > 0) ? (
        <ScheduleBoard
          variant="lists"
          dates={[date]}
          duties={sundayDuties}
          changedDutyIds={changedDutyIds}
          columns={dutyTypes}
          members={members}
          editable={canEdit && monthReady && dutyTypes.length > 0}
          editableFrom={today}
          highlightMemberId={user?.id}
          onDrop={applyDrop}
          onDragActiveChange={setDragActive}
          // Editing or adding one at a time saves straight away, so not
          // while there are unsaved moves.
          onDutyPress={
            dirty
              ? undefined
              : (id) => {
                  const duty = sundayDuties.find((d) => d.id === id);
                  if (duty) openDuty(duty);
                }
          }
          onAddPerson={dirty ? undefined : (when, dutyTypeId) => navigation.navigate("DutyEdit", { date: when, dutyTypeId })}
        />
      ) : null}
      {layout === "list" && day && sundayDuties.length === 0 && dutyTypes.length === 0 ? (
        <EmptyState
          icon="calendar-outline"
          title="No one scheduled yet"
          message={canEdit ? "Add the first duty for this Sunday." : "Check back once an Admin has made the schedule."}
        />
      ) : null}
      {layout === "list" && !day && loading ? (
        <Text style={{ color: palette.mutedText, textAlign: "center" }}>Loading…</Text>
      ) : null}
      {/* Room for the save bar, so it never covers the last row. */}
      {dirty ? <View style={{ height: 76 }} /> : null}
    </Screen>
    {dirty ? (
      <View style={[styles.saveBar, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.saveTitle, { color: palette.strongText }]} numberOfLines={1}>
            {ops.length} unsaved
          </Text>
          <Text style={{ color: palette.mutedText, fontSize: 12 }} numberOfLines={1}>
            Not saved yet
          </Text>
        </View>
        <Button title="Discard" variant="ghost" onPress={discardDraft} disabled={busy} />
        <Button title={busy ? "Saving…" : "Save changes"} icon="checkmark" onPress={saveDraft} loading={busy} />
      </View>
    ) : null}
    </View>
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

// The month board's unsaved moves: the duties as they now look (new ones
// with negative ids), the duties as they were when the draft began, and
// which ones were touched. Only touched duties are saved, so changes others
// make meanwhile to the rest aren't overwritten.
type Draft = { month: string; duties: Duty[]; base: Duty[]; touched: number[] };
type DraftOp =
  | { kind: "create"; tempId: number; input: DutyInput }
  | { kind: "update"; id: number; input: DutyInput }
  | { kind: "remove"; id: number };

// Kept while the app is open (see SundayView), and the next new duty's id.
let savedDraft: Draft | null = null;
let nextTempId = -1;

function startDraft(month: string, duties: Duty[]): Draft {
  return {
    month,
    duties: duties.map((duty) => ({ ...duty })),
    base: duties.map((duty) => ({ ...duty })),
    touched: [],
  };
}

// What saving the draft sends: one call per touched duty that differs.
function draftOps(draft: Draft): DraftOp[] {
  const before = new Map(draft.base.map((duty) => [duty.id, duty]));
  const after = new Map(draft.duties.map((duty) => [duty.id, duty]));
  const ops: DraftOp[] = [];
  for (const id of new Set(draft.touched)) {
    const was = before.get(id);
    const now = after.get(id);
    if (was && !now) {
      ops.push({ kind: "remove", id });
    } else if (!was && now) {
      ops.push({ kind: "create", tempId: id, input: toInput(now) });
    } else if (was && now && (was.member_id !== now.member_id || was.duty_type_id !== now.duty_type_id || was.service_date !== now.service_date)) {
      ops.push({ kind: "update", id, input: toInput(now) });
    }
  }
  return ops;
}

function toInput(duty: Duty): DutyInput {
  return {
    duty_type_id: duty.duty_type_id,
    service_date: duty.service_date,
    member_id: duty.member_id,
    // Backups are no longer used; one left over from before is kept as is,
    // unless it's now the person serving (the server refuses that).
    support_member_id: duty.support_member_id === duty.member_id ? null : duty.support_member_id,
    notes: duty.notes,
  };
}

const styles = StyleSheet.create({
  switcher: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  dateCard: { flexDirection: "row", alignItems: "center", paddingVertical: spacing.md },
  date: { fontSize: 18, fontWeight: "700" },
  saveBar: {
    position: "absolute",
    left: spacing.md,
    right: spacing.md,
    bottom: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: 14,
    padding: spacing.sm,
    paddingLeft: spacing.md,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  saveTitle: { fontSize: 15, fontWeight: "700" },
});
