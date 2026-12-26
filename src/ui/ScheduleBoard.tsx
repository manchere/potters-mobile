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
import { formatDate, relativeSunday, toIsoDate } from "../format";
import { radius, spacing, usePalette } from "../theme";
import { MemberBadge } from "./index";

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
  notes: string;
  // A short tag about who serves, e.g. "Marked away".
  member_tag?: string | null;
}

// A person being moved: from the members tray (fromDutyId null) or off a
// duty on the board.
export interface BoardPayload {
  memberId: number;
  name: string;
  color?: string | null;
  fromDutyId: number | null;
}

export type BoardTarget =
  // A cell: a duty on a Sunday -- the person is added to it.
  | { kind: "cell"; date: string; dutyTypeId: number }
  // A person's card (or an empty one): the person takes that place, and
  // whoever was there swaps into the place they came from.
  | { kind: "card"; dutyId: number }
  // The members tray: the person comes off the board.
  | { kind: "tray" };

type Rect = { key: string; x: number; y: number; width: number; height: number };

// Full layout (wide screens): a wide date column and roomy cells.
const DATE_WIDTH = 96;
const GAP = 6;
// Below this a cell is too narrow for the full layout, so it goes compact.
const FULL_MIN_CELL = 120;
// Compact layout (phones): a narrow date column and emoji headers.
const COMPACT_DATE_WIDTH = 44;
const COMPACT_GAP = 4;
// Narrower than this and the compact board scrolls sideways instead.
const COMPACT_MIN_CELL = 46;
// Each person is a square card at most this big.
const CARD_MAX = 64;
const CARD_MAX_COMPACT = 52;
// The Sunday lists: a list is the phone's full width, or this wide side by
// side when two or more fit.
const LIST_WIDTH = 300;
const LIST_GAP = 10;

const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const monthTitle = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

// Several Sundays as a Kanban-style board: a row per Sunday (new Sundays
// stack downward, so it never grows sideways), a column per duty, and in
// each cell the people serving it as small square cards -- their badge
// over their first name. The columns share the width there is, so the
// board fits a phone; it goes compact (emoji headers, short dates) when
// space is tight and only scrolls sideways if even that won't fit.
//
// Read-only unless editable; then rows from editableFrom on take people,
// from a tray above the board. A person can be moved two ways:
//  - hold and drag (or, with a mouse, just drag) onto a cell, onto someone
//    (to swap), or back onto the tray to take them off;
//  - tap them, then tap where they go (works anywhere, and for anyone who
//    finds dragging hard).
// The board only says what went where (onDrop); the screen applies it.
// changedDutyIds marks the cards with unsaved changes. While a drag is
// under way onDragActiveChange(true) lets the screen stop its scrolling.
//
// variant "lists" shows each Sunday as a section instead: its date, then a
// list per duty --
// stacked on a phone, side by side when there's room -- with a white card
// per person serving it (badge, full name, notes). The same drag, tap and
// tray rules apply; onDutyPress opens a duty to edit and onAddPerson adds
// someone to a duty.
export default function ScheduleBoard({
  variant = "grid",
  onDutyPress,
  onAddPerson,
  dates,
  duties,
  columns = [],
  members = [],
  editable = false,
  editableFrom,
  highlightDate,
  highlightMemberId,
  changedDutyIds,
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
  // The signed-in member, whose cards get a ring.
  highlightMemberId?: number;
  // Duties changed but not saved yet.
  changedDutyIds?: Set<number>;
  onDrop?: (payload: BoardPayload, target: BoardTarget) => void;
  onDragActiveChange?: (active: boolean) => void;
  onDatePress?: (date: string) => void;
  variant?: "grid" | "lists";
  onDutyPress?: (dutyId: number) => void;
  onAddPerson?: (date: string, dutyTypeId: number) => void;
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

  // The smallest target under the point that takes this payload, so a card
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
      overlay.setValue({ x: x - origin.current.x - 24, y: y - origin.current.y - 24 });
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
      overlay.setValue({ x: x - origin.current.x - 24, y: y - origin.current.y - 24 });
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
    !!a && a.memberId === b.memberId && a.fromDutyId === b.fromDutyId;
  const toggleSelect = (payload: BoardPayload) => setSelected((current) => (samePayload(current, payload) ? null : payload));

  // A drop target: registers itself, highlights while a drag is over it,
  // and takes a tap when a person is selected. A render helper rather than a
  // component, so re-rendering on hover never remounts (and so cancels) the
  // card being dragged.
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
    const from = dutyById.get(p.fromDutyId ?? -1);
    return !(from && from.service_date === date && from.duty_type_id === dutyTypeId);
  };
  const cardTakes = (dutyId: number, memberId: number | null) => (p: BoardPayload) =>
    p.fromDutyId !== dutyId && p.memberId !== memberId;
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
  // The square card: as big as the cell allows, up to a cap.
  const cellPadding = compact ? 2 : 3;
  // A wide cell hugs its row cards (38 tall), so the column is as slim as
  // the cards in it; a compact one fits its square cards.
  const ROW_CARD_HEIGHT = 38;
  const cardSize = Math.min(compact ? CARD_MAX_COMPACT : CARD_MAX, cellWidth - cellPadding * 2 - 2);

  const counts = new Map<number, number>();
  for (const duty of duties) {
    if (duty.member_id !== null) counts.set(duty.member_id, (counts.get(duty.member_id) ?? 0) + 1);
  }

  // A person as a square card: badge over first name. "you" rings the
  // badge; a tag (e.g. Marked away) turns the name orange; an unsaved
  // change gets a dot in the corner. With room, a small x takes them off.
  const personCard = (
    name: string,
    color: string | null | undefined,
    opts: { payload?: BoardPayload; tag?: string | null; you?: boolean; changed?: boolean; onRemove?: () => void; size?: number } = {},
  ) => {
    const size = opts.size ?? cardSize;
    const isSelected = !!opts.payload && samePayload(selected, opts.payload);
    const badge = Math.max(18, Math.round(size * 0.46));
    // In a roomy cell: a white row card -- badge and full name, as in the
    // Sunday lists. (Phones and the tray keep the small square card.)
    const wide = !compact && opts.size === undefined;
    const body = wide ? (
      <View
        style={[
          styles.rowCard,
          { width: cellWidth - cellPadding * 2 - 2, backgroundColor: palette.surface },
          opts.you && { borderLeftColor: tint, borderLeftWidth: 4 },
          opts.changed && { borderColor: palette.accentText },
          isSelected && { borderColor: tint, backgroundColor: `${tint}14` },
        ]}
        accessibilityLabel={[name, opts.tag, opts.changed ? "not saved yet" : null].filter(Boolean).join(", ")}
      >
        <MemberBadge name={name} color={color} size={24} />
        <Text style={[styles.rowCardName, { color: opts.tag ? palette.accentText : palette.strongText }]} numberOfLines={1}>
          {name}
        </Text>
        {opts.changed ? <View style={[styles.changedDot, { backgroundColor: palette.accentText }]} /> : null}
        {opts.onRemove ? (
          <Pressable onPress={opts.onRemove} hitSlop={8} accessibilityLabel={`Take ${name} off`}>
            <Ionicons name="close" size={14} color={palette.faintText} />
          </Pressable>
        ) : null}
      </View>
    ) : (
      <View
        style={[
          styles.card,
          { width: size, height: size, backgroundColor: palette.surface },
          isSelected && { borderColor: tint, borderWidth: 2, backgroundColor: `${tint}14` },
          opts.changed && !isSelected && { borderColor: palette.accentText },
        ]}
        accessibilityLabel={[name, opts.tag, opts.changed ? "not saved yet" : null].filter(Boolean).join(", ")}
      >
        <View style={[styles.badgeRing, { borderColor: opts.you ? tint : "transparent" }]}>
          <MemberBadge name={name} color={color} size={badge} />
        </View>
        <Text
          style={[styles.cardName, { fontSize: size < 50 ? 9 : 10, color: opts.tag ? palette.accentText : palette.strongText }]}
          numberOfLines={1}
        >
          {firstName(name)}
        </Text>
        {opts.changed ? <View style={[styles.changedDot, { backgroundColor: palette.accentText }]} /> : null}
        {opts.onRemove ? (
          <Pressable onPress={opts.onRemove} hitSlop={8} accessibilityLabel={`Take ${name} off`} style={styles.remove}>
            <Ionicons name="close" size={12} color={palette.faintText} />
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

  // One duty in a cell: who serves it as a card, or an empty card to drop
  // someone on when nobody is serving yet.
  const dutyCard = (duty: BoardDuty, canEdit: boolean) => {
    const filled = duty.member_id !== null && !!duty.member_name;
    const changed = changedDutyIds?.has(duty.id) ?? false;
    const content = filled ? (
      personCard(duty.member_name!, duty.member_color, {
        tag: duty.member_tag,
        you: duty.member_id === highlightMemberId,
        changed,
        payload: canEdit ? { memberId: duty.member_id!, name: duty.member_name!, color: duty.member_color, fromDutyId: duty.id } : undefined,
        onRemove:
          canEdit && !compact
            ? () => onDrop?.({ memberId: duty.member_id!, name: duty.member_name!, fromDutyId: duty.id }, { kind: "tray" })
            : undefined,
      })
    ) : (
      <View
        style={[
          styles.card,
          styles.emptyCard,
          compact ? { width: cardSize, height: cardSize } : { width: cellWidth - cellPadding * 2 - 2, height: 38 },
          { borderColor: palette.accentText },
        ]}
      >
        {compact ? (
          <Ionicons name="person-add-outline" size={16} color={palette.accentText} />
        ) : (
          <Text style={[styles.emptyText, { color: palette.accentText }]}>Nobody yet</Text>
        )}
      </View>
    );
    if (!canEdit) return <View key={duty.id}>{content}</View>;
    return dropTarget({
      id: `card:${duty.id}`,
      target: { kind: "card", dutyId: duty.id },
      payloadOk: cardTakes(duty.id, duty.member_id),
      style: [styles.cardTarget],
      children: content,
    });
  };

  const cell = (date: string, col: (typeof cols)[number]) => {
    const here = duties.filter((duty) => duty.service_date === date && keyFor(duty.duty_type_id, duty.duty_type_name) === col.key);
    const canEdit = rowEditable(date) && col.dutyTypeId !== null;
    const highlighted = date === highlightDate;
    const body = (
      <>
        {here.map((duty) => dutyCard(duty, canEdit))}
        {here.length === 0 ? (
          canEdit && !compact ? (
            <Text style={[styles.emptyText, { color: palette.accentText }]}>Nobody yet</Text>
          ) : (
            <Text style={[styles.hint, { color: canEdit ? palette.accentText : palette.faintText }]}>{canEdit ? "+" : "—"}</Text>
          )
        ) : null}
      </>
    );
    const style = [
      styles.cell,
      {
        width: cellWidth,
        padding: cellPadding,
        minHeight: (compact ? cardSize : ROW_CARD_HEIGHT) + cellPadding * 2 + 2,
        backgroundColor: "transparent", // the page shows through: only the cards stand out
        borderColor: "transparent",
      },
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
    const day = new Date(`${date}T00:00:00`);
    rows.push(
      <View key={date} style={[styles.row, { gap }]}>
        <Pressable
          onPress={onDatePress ? () => onDatePress(date) : undefined}
          disabled={!onDatePress}
          accessibilityLabel={shortDate(date)}
          style={[styles.dateCell, { width: dateWidth }, highlighted && { backgroundColor: `${tint}22` }]}
        >
          {compact ? (
            <>
              <Text style={[styles.compactDay, { color: highlighted ? tint : palette.strongText }]}>{day.getDate()}</Text>
              <Text style={[styles.compactMonth, { color: highlighted ? tint : palette.mutedText }]}>
                {day.toLocaleDateString("en-GB", { month: "short" })}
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

  // The Sunday lists (variant "lists").
  const sideBySide = boardWidth >= LIST_WIDTH * 2 + LIST_GAP;
  const listWidth = sideBySide ? LIST_WIDTH : boardWidth;

  // Someone serving a duty as a white card: badge, full name and notes.
  // An empty duty reads "Nobody yet" in amber, so gaps stand out.
  const personRow = (duty: BoardDuty, canEdit: boolean) => {
    const filled = duty.member_id !== null && !!duty.member_name;
    const changed = changedDutyIds?.has(duty.id) ?? false;
    const you = filled && duty.member_id === highlightMemberId;
    const payload: BoardPayload | undefined =
      canEdit && filled ? { memberId: duty.member_id!, name: duty.member_name!, color: duty.member_color, fromDutyId: duty.id } : undefined;
    const isSelected = !!payload && samePayload(selected, payload);
    const inner = (
      <View
        style={[
          styles.personRow,
          { backgroundColor: palette.surface },
          you && { borderLeftColor: tint, borderLeftWidth: 4 },
          changed && { borderColor: palette.accentText },
          isSelected && { borderColor: tint, backgroundColor: `${tint}14` },
        ]}
        accessibilityLabel={[filled ? duty.member_name : "Nobody yet", you ? "you" : null, changed ? "not saved yet" : null]
          .filter(Boolean)
          .join(", ")}
      >
        {filled ? (
          <MemberBadge name={duty.member_name!} color={duty.member_color} size={30} />
        ) : (
          <View style={[styles.nobodyDot, { borderColor: palette.accentText }]} />
        )}
        <View style={{ flex: 1, gap: 1 }}>
          <Text
            style={[styles.personName, { color: filled ? (duty.member_tag ? palette.accentText : palette.strongText) : palette.accentText }]}
            numberOfLines={1}
          >
            {filled ? duty.member_name : "Nobody yet"}
          </Text>
          {duty.member_tag ? <Text style={[styles.personNote, { color: palette.accentText }]}>{duty.member_tag}</Text> : null}
          {duty.notes ? (
            <Text style={[styles.personNote, { color: palette.mutedText }]} numberOfLines={2}>
              {duty.notes}
            </Text>
          ) : null}
        </View>
        {you ? <Text style={[styles.youTag, { color: tint, backgroundColor: `${tint}18` }]}>You</Text> : null}
        {changed ? <View style={[styles.changedDot, { backgroundColor: palette.accentText }]} /> : null}
        {canEdit && onDutyPress && duty.id > 0 ? (
          <Pressable onPress={() => onDutyPress(duty.id)} hitSlop={10} accessibilityLabel="Edit duty">
            <Ionicons name="create-outline" size={18} color={palette.faintText} />
          </Pressable>
        ) : null}
      </View>
    );
    const content = payload ? (
      <DragHandle payload={payload} drag={drag} onTap={() => toggleSelect(payload)}>
        {inner}
      </DragHandle>
    ) : (
      inner
    );
    if (!canEdit) return <View key={duty.id}>{content}</View>;
    return dropTarget({
      id: `card:${duty.id}`,
      target: { kind: "card", dutyId: duty.id },
      payloadOk: cardTakes(duty.id, duty.member_id),
      style: styles.personTarget,
      children: content,
    });
  };

  const renderLists = (date: string) => {
    return cols.map((col) => {
      const here = duties.filter((duty) => duty.service_date === date && keyFor(duty.duty_type_id, duty.duty_type_name) === col.key);
      const filled = here.filter((duty) => duty.member_id !== null && duty.member_name).length;
      const canEdit = rowEditable(date) && col.dutyTypeId !== null;
      const body = (
        <>
          <View style={styles.listHeader} accessibilityLabel={`${col.name}, ${filled}`}>
            <Text style={styles.listIcon}>{col.icon}</Text>
            <Text style={[styles.listTitle, { color: palette.strongText }]} numberOfLines={1}>
              {col.name}
            </Text>
            <Text style={[styles.listCount, { color: filled ? palette.mutedText : palette.accentText }]}>{filled}</Text>
          </View>
          {here.map((duty) => personRow(duty, canEdit))}
          {here.length === 0 ? (
            <View style={[styles.personRow, styles.emptyRow, { borderColor: palette.accentText }]}>
              <Text style={[styles.personNote, { color: palette.accentText, fontWeight: "600" }]}>Nobody yet</Text>
            </View>
          ) : null}
          {canEdit && onAddPerson ? (
            <Pressable
              onPress={() => onAddPerson(date, col.dutyTypeId!)}
              style={styles.addRow}
              accessibilityLabel={`Add a person to ${col.name}`}
            >
              <Ionicons name="add" size={18} color={palette.softText} />
              <Text style={[styles.addText, { color: palette.softText }]}>Add a person</Text>
            </Pressable>
          ) : null}
        </>
      );
      const style = [styles.list, { width: listWidth, backgroundColor: palette.subtle }];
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
    });
  };

  const terms = query.trim().toLowerCase();
  const trayMembers = members.filter((member) => !terms || member.name.toLowerCase().includes(terms));

  return (
    <View
      ref={rootRef}
      // No text selection on web: a mouse drag would select the names
      // instead, and react-native-web cancels the drag when that happens.
      style={[{ gap: spacing.md }, Platform.OS === "web" && (noSelect as object)]}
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
                    : `${Platform.OS === "web" ? "Drag" : "Hold and drag"} someone onto ${
                        variant === "lists" ? "a duty" : "an upcoming Sunday"
                      }, or tap them and then tap where they go.`}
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
                    <View key={member.id} style={{ alignItems: "center", gap: 2 }}>
                      {personCard(member.name, member.color, {
                        payload: { memberId: member.id, name: member.name, color: member.color, fromDutyId: null },
                        you: member.id === highlightMemberId,
                        size: 56,
                      })}
                      <Text style={[styles.count, { color: palette.faintText }]}>
                        {counts.get(member.id) ? `${counts.get(member.id)} on` : "—"}
                      </Text>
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
      ) : boardWidth === 0 ? null : variant === "lists" ? (
        // A section per Sunday: its date (tap to pick it), then its lists.
        <View style={{ gap: spacing.lg }}>
          {dates.map((date) => {
            const picked = dates.length > 1 && date === highlightDate;
            return (
              <View key={date} style={{ gap: spacing.sm }}>
                <Pressable
                  onPress={onDatePress ? () => onDatePress(date) : undefined}
                  disabled={!onDatePress}
                  style={[styles.listsDate, picked && { backgroundColor: `${tint}18` }]}
                  accessibilityLabel={formatDate(date)}
                >
                  <Ionicons name="calendar-outline" size={18} color={picked ? tint : palette.mutedText} />
                  <Text style={[styles.listsDateText, { color: picked ? tint : palette.strongText }]}>
                    {formatDate(date)}
                    <Text style={{ color: palette.mutedText, fontWeight: "400", fontSize: 14 }}>
                      {"  "}
                      {date < toIsoDate(new Date()) ? "Past Sunday" : relativeSunday(date)}
                    </Text>
                  </Text>
                </Pressable>
                <View style={styles.lists}>{renderLists(date)}</View>
              </View>
            );
          })}
        </View>
      ) : (
        // Scrolls sideways only when even the compact board can't fit.
        <ScrollView horizontal scrollEnabled={!dragging && overflows} showsHorizontalScrollIndicator={overflows}>
          <View style={{ gap }}>
            <View style={[styles.row, { gap }]}>
              <Text style={[styles.columnTitle, { width: dateWidth, color: palette.strongText }]} numberOfLines={1}>
                {compact ? "" : "Sunday"}
              </Text>
              {cols.map((col) => (
                <View key={col.key} style={[styles.column, { width: cellWidth }]} accessibilityLabel={col.name}>
                  <Text style={compact ? styles.columnIcon : styles.columnIconFull}>{col.icon}</Text>
                  <Text
                    style={[compact ? styles.columnName : styles.columnNameFull, { color: compact ? palette.mutedText : palette.strongText }]}
                    numberOfLines={1}
                  >
                    {col.name}
                  </Text>
                </View>
              ))}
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
          <Text style={[styles.overlayName, { color: palette.strongText }]} numberOfLines={1}>
            {firstName(dragging.name)}
          </Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

// Makes its child draggable. On touch, a drag starts after a short hold, so a
// quick swipe still scrolls the screen; with a mouse (web) it starts as soon
// as the pointer moves. A press that never turns into a drag is a tap.
const noSelect = { userSelect: "none", WebkitUserSelect: "none" };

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
    <View {...responder.panHandlers} style={Platform.OS === "web" ? ({ cursor: "grab", ...noSelect } as object) : undefined}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 15, fontWeight: "700" },
  row: { flexDirection: "row", gap: GAP, alignItems: "stretch" },
  monthTitle: { fontSize: 18, fontWeight: "700", marginTop: spacing.sm },
  columnTitle: { fontSize: 13, fontWeight: "700", alignSelf: "flex-end", paddingBottom: 2 },
  column: { alignItems: "center", paddingVertical: 2 },
  columnIcon: { fontSize: 18 },
  columnIconFull: { fontSize: 20 },
  columnName: { fontSize: 9, fontWeight: "700" },
  columnNameFull: { fontSize: 14, fontWeight: "700" },
  dateCell: { borderRadius: radius.md, padding: 2, justifyContent: "center", alignItems: "center" },
  compactDay: { fontSize: 17, fontWeight: "800" },
  compactMonth: { fontSize: 10, fontWeight: "700", textTransform: "uppercase" },
  // A cell is a small lane: its cards wrap, centered.
  cell: {
    borderWidth: 1,
    borderRadius: radius.sm,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    alignContent: "center",
    gap: 3,
  },
  hint: { fontSize: 14, textAlign: "center", alignSelf: "center" },
  cardTarget: { borderRadius: radius.sm },
  // A small white card with a soft shadow, no box line.
  card: {
    borderWidth: 1,
    borderColor: "transparent",
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 2,
    gap: 1,
    shadowColor: "#000",
    shadowOpacity: 0.1,
    shadowRadius: 1.5,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  emptyCard: { borderStyle: "dashed", backgroundColor: "transparent", shadowOpacity: 0, elevation: 0 },
  emptyText: { fontSize: 12, fontWeight: "600", textAlign: "center", alignSelf: "center" },
  rowCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "transparent",
    paddingHorizontal: 6,
    paddingVertical: 6,
    shadowColor: "#000",
    shadowOpacity: 0.1,
    shadowRadius: 1.5,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  rowCardName: { flex: 1, fontSize: 13, fontWeight: "600" },
  badgeRing: { borderWidth: 2, borderRadius: 999, padding: 1 },
  cardName: { fontWeight: "700", maxWidth: "100%" },
  changedDot: { position: "absolute", top: 3, left: 3, width: 6, height: 6, borderRadius: 3 },
  remove: { position: "absolute", top: 1, right: 1 },
  count: { fontSize: 9 },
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
    alignItems: "center",
    gap: 2,
    borderWidth: 2,
    borderRadius: radius.sm,
    padding: 6,
    width: 64,
    opacity: 0.95,
    zIndex: 1000,
    elevation: 8,
  },
  overlayName: { fontSize: 10, fontWeight: "700" },
  // The Sunday lists.
  lists: { flexDirection: "row", flexWrap: "wrap", gap: LIST_GAP, alignItems: "flex-start" },
  listsDate: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, paddingVertical: 4, borderRadius: 8 },
  listsDateText: { fontSize: 17, fontWeight: "700" },
  list: { borderRadius: 12, borderWidth: 1, borderColor: "transparent", padding: 8, gap: 6 },
  listHeader: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, paddingVertical: 2 },
  listIcon: { fontSize: 18 },
  listTitle: { flex: 1, fontSize: 16, fontWeight: "700" },
  listCount: { fontSize: 14, fontWeight: "700", paddingHorizontal: 4 },
  personTarget: { borderRadius: 8, borderWidth: 1, borderColor: "transparent" },
  personRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "transparent",
    paddingHorizontal: 10,
    paddingVertical: 8,
    minHeight: 48,
    shadowColor: "#000",
    shadowOpacity: 0.1,
    shadowRadius: 1.5,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  emptyRow: { borderStyle: "dashed", backgroundColor: "transparent", shadowOpacity: 0, elevation: 0, justifyContent: "center" },
  nobodyDot: { width: 30, height: 30, borderRadius: 15, borderWidth: 1.5, borderStyle: "dashed" },
  personName: { fontSize: 15, fontWeight: "600" },
  personNote: { fontSize: 12 },
  youTag: { fontSize: 11, fontWeight: "700", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 999, overflow: "hidden" },
  addRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, paddingVertical: 6, borderRadius: 8 },
  addText: { fontSize: 14, fontWeight: "600" },
});
