import { Ionicons } from "@expo/vector-icons";
import { useRoute, type RouteProp } from "@react-navigation/native";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { api } from "../api/client";
import type { AvailabilityMark, Duty, NonAvailabilityRequest } from "../api/types";
import { addDays, formatDate, MONTH_NAMES, parseDate, toIsoDate, upcomingSunday } from "../format";
import { useFocusLoad } from "../hooks/useFocusLoad";
import type { TabParamList } from "../navigation";
import { radius, sundayColors, spacing, usePalette } from "../theme";
import { Banner, Card, Screen, SectionTitle } from "../ui";
import RequestCard from "../ui/RequestCard";
import { LIVE } from "../api/live";

type CalendarData = { marks: AvailabilityMark[]; duties: Duty[]; requests: NonAvailabilityRequest[] };

// Every Sunday button is the same square, whatever it says.
const SUNDAY_SIZE = 80;
const SUNDAYS_SHOWN = 52;

type SundayState = "away" | "pending" | "duty" | "free";
const STATE_LABELS: Record<SundayState, string> = { away: "Away", pending: "Pending", duty: "On duty", free: "Free" };

// Time off, in one place: the Sundays you'll be away and the time-off
// requests you've sent about specific duties.
//
// FR6 / FR-3.1/3.2: a strip of the coming year's Sundays, all the same square
// button, to swipe through and tap the ones you expect to be away. Only
// Sundays -- duties only happen on Sundays. Marking is informational only;
// it's being scheduled on a marked day that triggers the time-off request
// flow (FR-4.2, flagged on Home/My Duties). Each Sunday is colored: red away
// (marked, or time off approved), orange a time-off request pending, green
// on duty.
//
// FR8 / FR-4.5: below, every request sent, newest first, with its status.
export default function AvailabilityCalendarScreen() {
  const palette = usePalette();
  const now = new Date();
  const { data, setData, refreshing, error, refresh } = useFocusLoad<CalendarData>(
    async () => {
      const [marks, duties, requests] = await Promise.all([
        api.availability.list(),
        api.duties.listMine(),
        api.nonAvailabilityRequests.listMine(),
      ]);
      return { marks, duties, requests };
    },
    { marks: [], duties: [], requests: [] },
    LIVE.calendar,
  );
  // Opened with focus "requests" (Home's "My requests"): scroll to them
  // once they've been laid out.
  const route = useRoute<RouteProp<TabParamList, "Calendar">>();
  const scrollRef = useRef<ScrollView>(null);
  const requestsY = useRef<number | null>(null);
  const wantRequests = useRef(false);
  const scrollToRequests = () => {
    if (wantRequests.current && requestsY.current !== null) {
      scrollRef.current?.scrollTo({ y: requestsY.current, animated: true });
      wantRequests.current = false;
    }
  };
  useEffect(() => {
    wantRequests.current = route.params?.focus === "requests";
    scrollToRequests();
  }, [route.params]);

  const today = toIsoDate(now);
  const away = data.marks.map((mark) => mark.date);
  const dutyDates = new Set(data.duties.map((duty) => duty.service_date));

  // Which Sunday is leftmost in the strip, for the month heading.
  const [firstSeen, setFirstSeen] = useState(0);

  // Every Sunday from the upcoming one, a year ahead, in one strip.
  const sundays: string[] = [];
  for (let date = upcomingSunday(now), i = 0; i < SUNDAYS_SHOWN; date = addDays(date, 7), i++) {
    sundays.push(toIsoDate(date));
  }
  // Away wins (you won't be there), then a pending request, then a duty.
  const requestsByDate = new Map<string, NonAvailabilityRequest[]>();
  for (const request of data.requests) {
    if (!request.service_date) continue;
    requestsByDate.set(request.service_date, [...(requestsByDate.get(request.service_date) ?? []), request]);
  }
  const stateOf = (date: string): SundayState => {
    const requests = requestsByDate.get(date) ?? [];
    if (away.includes(date) || requests.some((r) => r.status === "approved")) return "away";
    if (requests.some((r) => r.status === "pending")) return "pending";
    if (dutyDates.has(date)) return "duty";
    return "free";
  };

  const toggle = async (date: string) => {
    if (date < today) return;
    const isAway = away.includes(date);
    setData((current) => ({
      ...current,
      marks: isAway
        ? current.marks.filter((mark) => mark.date !== date)
        : [...current.marks, { id: -1, user_id: -1, date }],
    }));
    try {
      if (isAway) {
        await api.availability.unmark(date);
      } else {
        await api.availability.mark(date);
      }
    } catch {
      refresh();
    }
  };

  const upcomingAway = away.filter((date) => date >= today).sort();

  return (
    <Screen refreshing={refreshing} onRefresh={refresh} scrollRef={scrollRef}>
      <Banner tone="info">Swipe through the Sundays and tap one you expect to be away from church. Tap it again to undo.</Banner>
      {error ? <Banner tone="error">{error}</Banner> : null}

      <Card style={{ gap: spacing.md }}>
        <Text style={[styles.monthTitle, { color: palette.strongText }]}>
          {MONTH_NAMES[parseDate(sundays[firstSeen]).getMonth()]} {parseDate(sundays[firstSeen]).getFullYear()}
        </Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.strip}
          scrollEventThrottle={16}
          // The heading follows the leftmost Sunday in view.
          onScroll={(event) => {
            const index = Math.round(event.nativeEvent.contentOffset.x / (SUNDAY_SIZE + spacing.sm));
            setFirstSeen(Math.min(Math.max(index, 0), sundays.length - 1));
          }}
        >
          {sundays.map((date) => {
            const state = stateOf(date);
            const fill = state === "free" ? null : sundayColors[state];
            const day = parseDate(date);
            return (
              <Pressable
                key={date}
                onPress={() => toggle(date)}
                accessibilityRole="button"
                accessibilityState={{ selected: away.includes(date) }}
                accessibilityLabel={`${formatDate(date)}, ${STATE_LABELS[state].toLowerCase()}`}
                style={({ pressed }) => [
                  styles.sunday,
                  {
                    backgroundColor: fill ?? (pressed ? palette.subtle : palette.surfaceAlt),
                    borderColor: fill ?? palette.border,
                    opacity: pressed && fill ? 0.8 : 1,
                  },
                ]}
              >
                <Text style={[styles.sundayMonth, { color: fill ? "#ffffff" : palette.mutedText }]}>
                  {MONTH_NAMES[day.getMonth()].slice(0, 3).toUpperCase()}
                </Text>
                <Text style={[styles.sundayDate, { color: fill ? "#ffffff" : palette.strongText }]}>{day.getDate()}</Text>
                <Text style={[styles.sundayState, { color: fill ? "#ffffff" : palette.faintText }]} numberOfLines={1}>
                  {STATE_LABELS[state]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <View style={styles.legend}>
          <Legend color={sundayColors.away} label="Away" />
          <Legend color={sundayColors.pending} label="Pending" />
          <Legend color={sundayColors.duty} label="On duty" />
        </View>
      </Card>

      <SectionTitle>Sundays you'll be away</SectionTitle>
      {upcomingAway.length === 0 ? (
        <Text style={{ color: palette.mutedText }}>None marked.</Text>
      ) : (
        <Card style={{ padding: 0, gap: 0 }}>
          {upcomingAway.map((date, index) => (
            <View
              key={date}
              style={[styles.awayRow, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.divider }]}
            >
              <Text style={[styles.awayDate, { color: palette.strongText }]}>{formatDate(date)}</Text>
              {dutyDates.has(date) ? (
                <Text style={[styles.clash, { color: palette.accentText }]}>Duty that day</Text>
              ) : null}
              <Pressable onPress={() => toggle(date)} accessibilityLabel={`Remove ${formatDate(date)}`} hitSlop={8}>
                <Ionicons name="close-circle" size={22} color={palette.faintText} />
              </Pressable>
            </View>
          ))}
        </Card>
      )}

      <View
        style={{ gap: spacing.md }}
        onLayout={(event) => {
          requestsY.current = event.nativeEvent.layout.y;
          scrollToRequests();
        }}
      >
        <SectionTitle>Your time-off requests</SectionTitle>
        {data.requests.length === 0 ? (
          <Text style={{ color: palette.mutedText }}>
            None yet. If you can't make a duty, tap it under Schedule › My duties to ask for time off.
          </Text>
        ) : (
          data.requests.map((request) => <RequestCard key={request.id} request={request} />)
        )}
      </View>
    </Screen>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  const palette = usePalette();
  return (
    <View style={styles.legendItem}>
      <View style={{ width: 14, height: 14, borderRadius: 4, backgroundColor: color }} />
      <Text style={{ color: palette.mutedText, fontSize: 13 }}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  monthTitle: { fontSize: 17, fontWeight: "700" },
  strip: { gap: spacing.sm },
  sunday: {
    width: SUNDAY_SIZE,
    height: SUNDAY_SIZE,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: radius.md,
    gap: 1,
  },
  sundayMonth: { fontSize: 11, fontWeight: "700", letterSpacing: 0.8 },
  sundayDate: { fontSize: 24, fontWeight: "800" },
  sundayState: { fontSize: 11, fontWeight: "600" },
  legend: { flexDirection: "row", gap: spacing.lg },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
  awayRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: spacing.lg, borderRadius: radius.md },
  awayDate: { flex: 1, fontSize: 15, fontWeight: "600" },
  clash: { fontSize: 12, fontWeight: "700" },
});
