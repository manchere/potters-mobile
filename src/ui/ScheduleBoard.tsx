import { Ionicons } from "@expo/vector-icons";
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
  Text,
  TextInput,
  View,
} from "react-native";

import type { DutyType, Member } from "../api/types";
import { radius, spacing, usePalette } from "../theme";
import { Badge, MemberBadge } from "./index";

// One duty as the board shows it. The Schedule passes its duties as they
// are; the History report maps its rows onto this.
export interface BoardDuty {
  id: number;
  service_date: string; // "YYYY-MM-DD"
  // null when unknown (report rows): the column is then matched by name.
  duty_type_id: number | null;
  duty_type_name: string;
  duty_type_icon: string;
  member_id: number | null;
  member_name?: string | null;
  member_color?: string | null;
  support_member_id: number | null;
  support_member_name?: string | null;
  support_member_color?: string | null;
  notes: string;
  // A short tag beside the serving member, e.g. "Marked away".
  member_tag?: string | null;
}

export type BoardSlot = "serving" | "backup";

// A member being moved: from the members tray (fromDutyId null) or out of
// one of a duty's two slots.
export interface BoardPayload {
  memberId: number;
  name: string;
  color?: string | null;
  fromDutyId: number | null;
  fromSlot: BoardSlot | null;
}

export type BoardTarget =
  | { kind: "cell"; date: string; dutyTypeId: number }
  | { kind: "slot"; dutyId: number; slot: BoardSlot }
  | { kind: "tray" };

type Rect = { key: string; x: number; y: number; width: number; height: number };

// Full layout: a wide date column and cells roomy enough for a name chip.
const DATE_WIDTH = 96;
const GAP = 6;
// Below this a cell can't hold a full chip, so the board goes compact.
const FULL_MIN_CELL = 130;
// Compact layout (phones): a narrow date column, emoji headers, and each
// person as their badge over their first name.
const COMPACT_DATE_WIDTH = 46;
const COMPACT_GAP = 4;
// Narrower than this and the compact board scrolls sideways instead.
const COMPACT_MIN_CELL = 46;

const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const monthTitle = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });

// Several Sundays as one grid, like a serving rota sheet (and the desktop
// board, src/Views/ScheduleBoard): a row per Sunday under a heading for
// each month, a column per duty type, and in each cell who serves with
// their backup beneath. The columns share the width there is, so the whole
// board fits on a phone: when a full name chip won't fit in a cell it goes
// compact (emoji column headers, a short date, each person as their badge
// over their first name), and only scrolls sideways if even that won't fit.
//
// Read-only unless editable; then rows from editableFrom on take members,
// from a tray above the grid. A member can be moved two ways:
//  - hold and drag (or, with a mouse, just drag) onto a cell, onto someone
//    (to swap), onto a backup line, or back onto the tray to take them off;
//  - tap them, then tap where they go (works anywhere, and for anyone who
//    finds dragging hard).
// The board only says what went where (onDrop); the screen applies it.
// While a drag is under way onDragActiveChange(true) lets the screen stop
// its own scrolling.
export default function ScheduleBoard({
  dates,
  duties,
  columns = [],
  members = [],
  editable = false,
  editableFrom,
  highlightDate,
  highlightMemberId,
  onDrop,
  onDragActiveChange,
  onDatePress,
}: {
  // The rows, "YYYY-MM-DD", in order.
  dates: string[];
  duties: BoardDuty[];
  // The duty types, in order; when empty, whichever the duties use.
  columns?: DutyType[];
  members?: Member[];
  editable?: boolean;
  // Rows before this date stay read-only.
  editableFrom?: string;
  // Marks one row, e.g. the Sunday picked.
  highlightDate?: string;
  // The signed-in member, whose chips get a "You" tag.
  highlightMemberId?: number;
  onDrop?: (payload: BoardPayload, target: BoardTarget) => void;
  onDragActiveChange?: (active: boolean) => void;
  onDatePress?: (date: string) => void;
}) {
  const palette = usePalette();
  const tint = palette.dark ? palette.accentText : palette.primary;

  const [selected, setSelected] = useState<BoardPayload | null>(null);
  const [dragging, setDragging] = useState<BoardPayload | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // The board's own width, to share out between the columns.
  const [boardWidth, setBoardWidth] = useState(0);
  const overlay = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;

  // Drop targets by key; measured when a drag starts (nothing scrolls during
  // a drag, so they stay put until it ends).
  const targets = useRef(new Map<string, { view: View | null; target: BoardTarget; payloadOk: (p: BoardPayload) => boolean }>());
  const rects = useRef<Rect[]>([]);
  const rootRef = useRef<View>(null);
  const origin = useRef({ x: 0, y: 0 });
  const dragRef = useRef<BoardPayload | null>(null);

  const measure = (view: View | null) =>
    new Promise<{ x: number; y: number; width: number; height: number } | null>((resolve) => {
      if (!view) return resolve(null);
      view.measureInWindow((x, y, w, h) => resolve({ x, y, width: w, height: h }));
    });

  // The smallest target under the point that takes this payload, so a slot
  // wins over the cell around it.
  const targetAt = (x: number, y: number, payload: BoardPayload): string | null => {
    let best: Rect | null = null;
    for (const rect of rects.current) {
      const entry = targets.current.get(rect.key);
      if (!entry || !entry.payloadOk(payload)) continue;
      if (x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height) {
        if (!best || rect.width * rect.height < best.width * best.height) best = rect;
      }
    }
    return best?.key ?? null;
  };

  const drag = {
    start: async (payload: BoardPayload, x: number, y: number) => {
      dragRef.current = payload;
      setSelected(null);
      setDragging(payload);
      onDragActiveChange?.(true);
      const root = await measure(rootRef.current);
      origin.current = root ? { x: root.x, y: root.y } : { x: 0, y: 0 };
      overlay.setValue({ x: x - origin.current.x - 24, y: y - origin.current.y - 22 });
      const measured = await Promise.all(
        [...targets.current.entries()].map(async ([key, entry]) => {
          const rect = await measure(entry.view);
          return rect ? { key, ...rect } : null;
        }),
      );
      rects.current = measured.filter((rect): rect is Rect => rect !== null);
    },
    move: (x: number, y: number) => {
      const payload = dragRef.current;
      if (!payload) return;
      overlay.setValue({ x: x - origin.current.x - 24, y: y - origin.current.y - 22 });
      const key = targetAt(x, y, payload);
      setHoverKey((current) => (current === key ? current : key));
    },
    end: (x: number | null, y: number | null) => {
      const payload = dragRef.current;
      dragRef.current = null;
      setDragging(null);
      setHoverKey(null);
      onDragActiveChange?.(false);
      if (!payload || x === null || y === null) return;
      const key = targetAt(x, y, payload);
      const entry = key ? targets.current.get(key) : undefined;
      if (entry) onDrop?.(payload, entry.target);
    },
  };

  const samePayload = (a: BoardPayload | null, b: BoardPayload) =>
    !!a && a.memberId === b.memberId && a.fromDutyId === b.fromDutyId && a.fromSlot === b.fromSlot;
  const toggleSelect = (payload: BoardPayload) => setSelected((current) => (samePayload(current, payload) ? null : payload));

  // A drop target: registers itself, highlights while a drag is over it,
  // and takes a tap when a member is selected. A render helper rather than a
  // component, so re-rendering on hover never remounts (and so cancels) the
  // chip being dragged.
  const dropTarget = ({
    id,
    target,
    payloadOk,
    style,
    hoverStyle,
    children,
  }: {
    id: string;
    target: BoardTarget;
    payloadOk: (p: BoardPayload) => boolean;
    style?: StyleProp<ViewStyle>;
    hoverStyle?: StyleProp<ViewStyle>;
    children: ReactNode;
  }) => {
    const active = dragging ?? selected;
    const offered = !!active && payloadOk(active);
    return (
      <Pressable
        key={id}
        ref={(view) => {
          if (view) targets.current.set(id, { view: view as unknown as View, target, payloadOk });
          else targets.current.delete(id);
        }}
        onPress={
          selected
            ? () => {
                if (!payloadOk(selected)) return;
                const payload = selected;
                setSelected(null);
                onDrop?.(payload, target);
              }
            : undefined
        }
        disabled={!selected}
        style={[style, offered && { borderColor: tint }, hoverKey === id && [{ backgroundColor: `${tint}22`, borderColor: tint }, hoverStyle]]}
      >
        {children}
      </Pressable>
    );
  };

  // What each target takes (same rules as the desktop board).
  const dutyById = useMemo(() => new Map(duties.map((duty) => [duty.id, duty])), [duties]);
  const cellTakes = (date: string, dutyTypeId: number) => (p: BoardPayload) => {
    const from = p.fromSlot === "serving" ? dutyById.get(p.fromDutyId ?? -1) : undefined;
    return !(from && from.service_date === date && from.duty_type_id === dutyTypeId);
  };
  const slotTakes = (dutyId: number, slot: BoardSlot, memberId: number | null) => (p: BoardPayload) =>
    !(p.fromDutyId === dutyId && p.fromSlot === slot) && p.memberId !== memberId;
  const trayTakes = (p: BoardPayload) => p.fromDutyId !== null;
  const rowEditable = (date: string) => editable && (!editableFrom || date >= editableFrom);

  // Columns: the given duty types, else those the duties use.
  const keyFor = (id: number | null, name: string) => (id !== null && id > 0 ? `#${id}` : name);
  const cols: { key: string; dutyTypeId: number | null; icon: string; name: string }[] = columns.map((type) => ({
    key: keyFor(type.id, type.name),
    dutyTypeId: type.id,
    icon: type.icon,
    name: type.name,
  }));
  if (cols.length === 0) {
    for (const duty of duties) {
      const key = keyFor(duty.duty_type_id, duty.duty_type_name);
      if (!cols.some((col) => col.key === key)) {
        cols.push({ key, dutyTypeId: duty.duty_type_id, icon: duty.duty_type_icon, name: duty.duty_type_name });
      }
    }
  }

  // Share the width between the columns: full cells if they're roomy
  // enough, else compact ones, else compact at their narrowest (and scroll).
  const fullCell = cols.length ? (boardWidth - DATE_WIDTH - cols.length * GAP) / cols.length : 0;
  const compact = fullCell < FULL_MIN_CELL;
  const dateWidth = compact ? COMPACT_DATE_WIDTH : DATE_WIDTH;
  const gap = compact ? COMPACT_GAP : GAP;
  const cellWidth = compact
    ? Math.max(COMPACT_MIN_CELL, Math.floor((boardWidth - COMPACT_DATE_WIDTH - cols.length * COMPACT_GAP) / Math.max(cols.length, 1)))
    : Math.floor(fullCell);
  const overflows = compact && cellWidth * cols.length + COMPACT_DATE_WIDTH + cols.length * COMPACT_GAP > boardWidth;

  const counts = new Map<number, number>();
  for (const duty of duties) {
    for (const id of [duty.member_id, duty.support_member_id]) {
      if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }

  const chip = (
    name: string,
    color: string | null | undefined,
    opts: {
      payload?: BoardPayload;
      tag?: string | null;
      detail?: string;
      onRemove?: () => void;
      you?: boolean;
      small?: boolean;
      compact?: boolean;
    } = {},
  ) => {
    const isSelected = !!opts.payload && samePayload(selected, opts.payload);
    // Compact: the badge over the first name, centered. A tag (e.g. Marked
    // away) turns the name orange; "you" rings the badge. Taking someone
    // off is by dragging (or tapping) them onto Members.
    const body = opts.compact ? (
      <View
        style={[
          styles.compactChip,
          isSelected && { borderColor: tint, backgroundColor: `${tint}18` },
        ]}
        accessibilityLabel={opts.tag ? `${name}, ${opts.tag}` : name}
      >
        <View style={[styles.compactBadgeRing, { borderColor: opts.you ? tint : "transparent" }]}>
          <MemberBadge name={name} color={color} size={opts.small ? 18 : 24} />
        </View>
        <Text
          style={[
            opts.small ? styles.compactNameSmall : styles.compactName,
            { color: opts.tag ? palette.accentText : opts.small ? palette.softText : palette.strongText },
          ]}
          numberOfLines={1}
        >
          {firstName(name)}
        </Text>
      </View>
    ) : (
      <View
        style={[
          styles.chip,
          opts.small ? styles.chipSmall : { backgroundColor: palette.surface, borderColor: palette.border },
          isSelected && { borderColor: tint, borderWidth: 2 },
        ]}
      >
        <MemberBadge name={name} color={color} size={opts.small ? 18 : 24} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.chipNameRow}>
            <Text style={[opts.small ? styles.chipNameSmall : styles.chipName, { color: palette.strongText }]} numberOfLines={1}>
              {name}
            </Text>
            {opts.you ? <Badge label="You" color={tint} /> : null}
            {opts.tag ? <Badge label={opts.tag} color={palette.accentText} /> : null}
          </View>
          {opts.detail ? <Text style={{ color: palette.faintText, fontSize: 11 }}>{opts.detail}</Text> : null}
        </View>
        {opts.onRemove ? (
          <Pressable onPress={opts.onRemove} hitSlop={10} accessibilityLabel={`Take ${name} off`}>
            <Ionicons name="close" size={16} color={palette.faintText} />
          </Pressable>
        ) : null}
      </View>
    );
    if (!opts.payload) return body;
    return (
      <DragHandle payload={opts.payload} drag={drag} onTap={() => toggleSelect(opts.payload!)}>
        {body}
      </DragHandle>
    );
  };

  const serving = (duty: BoardDuty, canEdit: boolean) => {
    const filled = duty.member_id !== null && !!duty.member_name;
    const you = filled && duty.member_id === highlightMemberId;
    const content = filled ? (
      chip(duty.member_name!, duty.member_color, {
        tag: duty.member_tag,
        you,
        compact,
        payload: canEdit
          ? { memberId: duty.member_id!, name: duty.member_name!, color: duty.member_color, fromDutyId: duty.id, fromSlot: "serving" }
          : undefined,
        onRemove: canEdit && !compact
          ? () =>
              onDrop?.(
                { memberId: duty.member_id!, name: duty.member_name!, fromDutyId: duty.id, fromSlot: "serving" },
                { kind: "tray" },
              )
          : undefined,
      })
    ) : (
      <Text style={{ color: palette.accentText, fontWeight: "700", fontStyle: "italic", fontSize: 13 }}> </Text>
    );
    if (!canEdit) return content;
    return dropTarget({
      id: `slot:${duty.id}:serving`,
      target: { kind: "slot", dutyId: duty.id, slot: "serving" },
      payloadOk: slotTakes(duty.id, "serving", duty.member_id),
      style: [styles.slot, { borderColor: "transparent" }],
      children: content,
    });
  };

  const backup = (duty: BoardDuty, canEdit: boolean) => {
    const filled = duty.support_member_id !== null && !!duty.support_member_name;
    if (!canEdit && !filled) return null;
    const content = (
      <View style={[styles.backupLine, compact && { paddingLeft: 0 }]}>
        <View style={{ flex: 1, minWidth: 0 }}>
          {filled ? (
            chip(duty.support_member_name!, duty.support_member_color, {
              small: true,
              compact,
              you: duty.support_member_id === highlightMemberId,
              payload: canEdit
                ? {
                    memberId: duty.support_member_id!,
                    name: duty.support_member_name!,
                    color: duty.support_member_color,
                    fromDutyId: duty.id,
                    fromSlot: "backup",
                  }
                : undefined,
              onRemove: canEdit && !compact
                ? () =>
                    onDrop?.(
                      { memberId: duty.support_member_id!, name: duty.support_member_name!, fromDutyId: duty.id, fromSlot: "backup" },
                      { kind: "tray" },
                    )
                : undefined,
            })
          ) : (
            <Text
              style={[styles.hint, { color: palette.faintText }, compact ? styles.compactHint : { textAlign: "left" }]}
              numberOfLines={1}
            >
              {compact ? "+ backup" : "drop a backup here"}
            </Text>
          )}
        </View>
      </View>
    );
    if (!canEdit) return content;
    return dropTarget({
      id: `slot:${duty.id}:backup`,
      target: { kind: "slot", dutyId: duty.id, slot: "backup" },
      payloadOk: slotTakes(duty.id, "backup", duty.support_member_id),
      style: [styles.slot, { borderColor: filled ? "transparent" : palette.inputBorder }, !filled && { borderStyle: "dashed" }],
      children: content,
    });
  };

  const cell = (date: string, col: (typeof cols)[number]) => {
    const here = duties.filter((duty) => duty.service_date === date && keyFor(duty.duty_type_id, duty.duty_type_name) === col.key);
    const canEdit = rowEditable(date) && col.dutyTypeId !== null;
    const highlighted = date === highlightDate;
    const body = (
      <>
        {here.map((duty) => (
          <View key={duty.id} style={{ gap: 2 }}>
            {serving(duty, canEdit)}
            {backup(duty, canEdit)}
            {duty.notes ? (
              <Text style={{ color: palette.mutedText, fontSize: 11, fontStyle: "italic" }} numberOfLines={2}>
                {duty.notes}
              </Text>
            ) : null}
          </View>
        ))}
        {here.length === 0 ? (
          <Text style={[styles.hint, { color: palette.faintText }]}>{canEdit ? (compact ? "+" : "Drop here") : "—"}</Text>
        ) : null}
      </>
    );
    const style = [
      styles.cell,
      { width: cellWidth, backgroundColor: palette.surface, borderColor: highlighted ? tint : palette.border },
      compact && styles.compactCell,
      here.length === 0 && { justifyContent: "center" as const },
    ];
    if (!canEdit) {
      return (
        <View key={col.key} style={style}>
          {body}
        </View>
      );
    }
    return dropTarget({
      id: `cell:${date}:${col.dutyTypeId}`,
      target: { kind: "cell", date, dutyTypeId: col.dutyTypeId! },
      payloadOk: cellTakes(date, col.dutyTypeId!),
      style,
      hoverStyle: { borderWidth: 2 },
      children: body,
    });
  };

  // Rows, with a month heading each time the month changes -- only when
  // the board spans more than one month (else the screen already says it).
  const rows: ReactNode[] = [];
  const manyMonths = new Set(dates.map((date) => date.slice(0, 7))).size > 1;
  let month = "";
  for (const date of dates) {
    if (manyMonths && date.slice(0, 7) !== month) {
      month = date.slice(0, 7);
      rows.push(
        <Text key={`month:${month}`} style={[styles.monthTitle, { color: palette.strongText }]}>
          {monthTitle(date)}
        </Text>,
      );
    }
    const highlighted = date === highlightDate;
    rows.push(
      <View key={date} style={[styles.row, { gap }]}>
        <Pressable
          onPress={onDatePress ? () => onDatePress(date) : undefined}
          disabled={!onDatePress}
          accessibilityLabel={shortDate(date)}
          style={[styles.dateCell, { width: dateWidth }, compact && styles.compactDateCell, highlighted && { backgroundColor: `${tint}22` }]}
        >
          {compact ? (
            <>
              <Text style={[styles.compactDay, { color: highlighted ? tint : palette.strongText }]}>
                {new Date(`${date}T00:00:00`).getDate()}
              </Text>
              <Text style={[styles.compactMonth, { color: highlighted ? tint : palette.mutedText }]}>
                {new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { month: "short" })}
              </Text>
            </>
          ) : (
            <Text style={{ color: highlighted ? tint : palette.text, fontWeight: "700", fontSize: 13 }}>{shortDate(date)}</Text>
          )}
        </Pressable>
        {cols.map((col) => cell(date, col))}
      </View>,
    );
  }

  const terms = query.trim().toLowerCase();
  const trayMembers = members.filter((member) => !terms || member.name.toLowerCase().includes(terms));

  return (
    <View
      ref={rootRef}
      style={{ gap: spacing.md }}
      onLayout={(event) => {
        const width = Math.floor(event.nativeEvent.layout.width);
        setBoardWidth((current) => (current === width ? current : width));
      }}
    >
      {editable
        ? dropTarget({
            id: "tray",
            target: { kind: "tray" },
            payloadOk: trayTakes,
            style: [styles.tray, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }],
            hoverStyle: { borderColor: palette.error, backgroundColor: palette.errorBg },
            children: (
              <>
                <Text style={[styles.title, { color: palette.strongText }]}>Members</Text>
                <Text style={{ color: palette.faintText, fontSize: 12 }}>
                  {(dragging ?? selected)?.fromDutyId != null
                    ? "Drop here to take them off."
                    : Platform.OS === "web"
                      ? "Drag a member onto any upcoming Sunday, or tap them and then tap where they go."
                      : "Hold and drag a member onto any upcoming Sunday, or tap them and then tap where they go."}
                </Text>
                <View style={[styles.search, { backgroundColor: palette.input, borderColor: palette.inputBorder }]}>
                  <Ionicons name="search" size={16} color={palette.faintText} />
                  <TextInput
                    style={[styles.searchInput, { color: palette.text }]}
                    placeholder="Search members"
                    placeholderTextColor={palette.faintText}
                    value={query}
                    onChangeText={setQuery}
                    autoCorrect={false}
                  />
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} scrollEnabled={!dragging} contentContainerStyle={{ gap: spacing.sm }}>
                  {trayMembers.map((member) => (
                    <View key={member.id} style={{ width: compact ? 64 : 160 }}>
                      {chip(member.name, member.color, {
                        payload: { memberId: member.id, name: member.name, color: member.color, fromDutyId: null, fromSlot: null },
                        detail: counts.get(member.id) ? `${counts.get(member.id)} on this view` : "Not on yet",
                        you: member.id === highlightMemberId,
                        compact,
                      })}
                      {compact ? (
                        <Text style={[styles.compactCount, { color: palette.faintText }]} numberOfLines={1}>
                          {counts.get(member.id) ? `${counts.get(member.id)} on` : "—"}
                        </Text>
                      ) : null}
                    </View>
                  ))}
                  {trayMembers.length === 0 ? <Text style={{ color: palette.mutedText }}>No members match.</Text> : null}
                </ScrollView>
              </>
            ),
          })
        : null}

      {selected ? (
        <View style={[styles.selectedBar, { backgroundColor: `${tint}18`, borderColor: tint }]}>
          <Text style={{ color: palette.strongText, flex: 1 }}>
            Tap {selected.fromDutyId === null ? "a cell or a person" : "a cell, a person, or Members"} to place{" "}
            <Text style={{ fontWeight: "700" }}>{selected.name}</Text>.
          </Text>
          <Pressable onPress={() => setSelected(null)} hitSlop={10} accessibilityLabel="Cancel">
            <Ionicons name="close-circle" size={20} color={palette.mutedText} />
          </Pressable>
        </View>
      ) : null}

      {dates.length === 0 || cols.length === 0 ? (
        <Text style={{ color: palette.mutedText }}>No duties to show.</Text>
      ) : boardWidth === 0 ? null : (
        // Scrolls sideways only when even the compact board can't fit.
        <ScrollView horizontal scrollEnabled={!dragging && overflows} showsHorizontalScrollIndicator={overflows}>
          <View style={{ gap }}>
            <View style={[styles.row, { gap }]}>
              <Text style={[styles.columnTitle, { width: dateWidth, color: palette.strongText }]} numberOfLines={1}>
                {compact ? "" : "Date (Sunday)"}
              </Text>
              {cols.map((col) =>
                compact ? (
                  <View key={col.key} style={[styles.compactColumn, { width: cellWidth }]} accessibilityLabel={col.name}>
                    <Text style={styles.compactColumnIcon}>{col.icon}</Text>
                    <Text style={[styles.compactColumnName, { color: palette.mutedText }]} numberOfLines={1}>
                      {col.name}
                    </Text>
                  </View>
                ) : (
                  <Text key={col.key} style={[styles.columnTitle, { width: cellWidth, color: palette.strongText }]} numberOfLines={1}>
                    {col.icon} {col.name}
                  </Text>
                ),
              )}
            </View>
            {rows}
          </View>
        </ScrollView>
      )}

      {dragging ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.overlay, { backgroundColor: palette.surface, borderColor: tint, transform: overlay.getTranslateTransform() }]}
        >
          <MemberBadge name={dragging.name} color={dragging.color} size={24} />
          <Text style={[styles.chipName, { color: palette.strongText }]} numberOfLines={1}>
            {dragging.name}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

// Makes its child draggable. On touch, a drag starts after a short hold, so a
// quick swipe still scrolls the screen; with a mouse (web) it starts as soon
// as the pointer moves. A press that never turns into a drag is a tap.
function DragHandle({
  payload,
  drag,
  onTap,
  children,
}: {
  payload: BoardPayload;
  drag: {
    start: (payload: BoardPayload, x: number, y: number) => void;
    move: (x: number, y: number) => void;
    end: (x: number | null, y: number | null) => void;
  };
  onTap: () => void;
  children: ReactNode;
}) {
  // The latest props, for the responder created once below.
  const latest = useRef({ payload, drag, onTap });
  latest.current = { payload, drag, onTap };
  const state = useRef({ active: false, moved: false, timer: undefined as ReturnType<typeof setTimeout> | undefined });

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderGrant: (event) => {
          const { pageX, pageY } = event.nativeEvent;
          state.current.active = false;
          state.current.moved = false;
          if (Platform.OS !== "web") {
            state.current.timer = setTimeout(() => {
              state.current.active = true;
              latest.current.drag.start(latest.current.payload, pageX, pageY);
            }, 200);
          }
        },
        onPanResponderMove: (event, gesture) => {
          const { pageX, pageY } = event.nativeEvent;
          if (Math.abs(gesture.dx) + Math.abs(gesture.dy) > 6) state.current.moved = true;
          if (state.current.active) {
            latest.current.drag.move(pageX, pageY);
          } else if (Platform.OS === "web" && state.current.moved) {
            state.current.active = true;
            latest.current.drag.start(latest.current.payload, pageX, pageY);
          }
        },
        onPanResponderRelease: (event) => {
          clearTimeout(state.current.timer);
          if (state.current.active) {
            latest.current.drag.end(event.nativeEvent.pageX, event.nativeEvent.pageY);
          } else if (!state.current.moved) {
            latest.current.onTap();
          }
          state.current.active = false;
        },
        onPanResponderTerminate: () => {
          clearTimeout(state.current.timer);
          if (state.current.active) latest.current.drag.end(null, null);
          state.current.active = false;
        },
        // Lets a scroll view take over until the drag has started.
        onPanResponderTerminationRequest: () => !state.current.active,
      }),
    [],
  );

  return (
    <View {...responder.panHandlers} style={Platform.OS === "web" ? ({ cursor: "grab" } as object) : undefined}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 15, fontWeight: "700" },
  row: { flexDirection: "row", gap: GAP, alignItems: "stretch" },
  monthTitle: { fontSize: 20, fontWeight: "700", marginTop: spacing.md },
  columnTitle: { fontSize: 13, fontWeight: "700", paddingVertical: 4 },
  dateCell: { width: DATE_WIDTH, borderRadius: radius.md, padding: 6, justifyContent: "center" },
  cell: { borderWidth: 1, borderRadius: radius.md, padding: 4, gap: 4, minHeight: 44 },
  compactCell: { padding: 2, gap: 2, minHeight: 52, borderRadius: radius.sm },
  compactDateCell: { padding: 2, alignItems: "center" },
  compactDay: { fontSize: 17, fontWeight: "800" },
  compactMonth: { fontSize: 10, fontWeight: "700", textTransform: "uppercase" },
  compactColumn: { alignItems: "center", paddingVertical: 2 },
  compactColumnIcon: { fontSize: 18 },
  compactColumnName: { fontSize: 9, fontWeight: "700" },
  compactChip: { alignItems: "center", borderWidth: 1, borderColor: "transparent", borderRadius: radius.sm, paddingVertical: 2 },
  compactBadgeRing: { borderWidth: 2, borderRadius: 999, padding: 1 },
  compactName: { fontSize: 10, fontWeight: "700", marginTop: 1, maxWidth: "100%" },
  compactNameSmall: { fontSize: 9, fontWeight: "600", maxWidth: "100%" },
  compactHint: { fontSize: 9, paddingVertical: 2 },
  compactCount: { fontSize: 9, textAlign: "center" },
  backupLine: { flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 4 },
  slot: { borderWidth: 1, borderRadius: radius.md },
  hint: { fontSize: 12, textAlign: "center" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: 4,
    paddingHorizontal: 5,
  },
  chipSmall: { borderWidth: 0, paddingVertical: 1, paddingHorizontal: 0 },
  chipNameRow: { flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" },
  chipName: { fontSize: 13, fontWeight: "700", flexShrink: 1 },
  chipNameSmall: { fontSize: 12, fontWeight: "600", flexShrink: 1 },
  tray: { borderWidth: 1, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.sm,
  },
  searchInput: { flex: 1, paddingVertical: 7, fontSize: 14 },
  selectedBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.sm,
  },
  overlay: {
    position: "absolute",
    left: 0,
    top: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 2,
    borderRadius: radius.md,
    paddingVertical: 5,
    paddingHorizontal: 8,
    maxWidth: 220,
    opacity: 0.95,
    zIndex: 1000,
    elevation: 8,
  },
});
