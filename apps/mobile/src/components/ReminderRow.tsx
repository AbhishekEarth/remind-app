import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import * as Haptics from 'expo-haptics';
import type { ChronologicalBucket, ReminderCategory } from '@remind/shared';

export interface ReminderRowProps {
  id: string;
  title: string;
  category: ReminderCategory;
  dueLabel: string;
  bucket: ChronologicalBucket;
  escalationCount: number;
  isDark: boolean;
  onComplete: (id: string) => void;
  onOpenActions: (id: string) => void;
}

const BUCKET_BAR_COLORS: Record<ChronologicalBucket, string> = {
  OVERDUE: '#EF4444',
  TODAY: '#F59E0B',
  TOMORROW: '#3B82F6',
  LATER: '#8B5CF6',
};

const SWIPE_THRESHOLD = 96;

function rubberband(overshoot: number, dimension: number, constant = 0.55) {
  'worklet';
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

export const ReminderRow = React.memo(function ReminderRow({
  id,
  title,
  category,
  dueLabel,
  bucket,
  escalationCount,
  isDark,
  onComplete,
  onOpenActions,
}: ReminderRowProps) {
  const reduced = useReducedMotion();
  const translateX = useSharedValue(0);
  const contextX = useSharedValue(0);

  const pan = usePanGesture({
    activeOffsetX: [-12, 12],
    onActivate: () => {
      contextX.set(translateX.get());
    },
    onUpdate: (e) => {
      const next = contextX.get() + e.translationX;
      if (next < 0) {
        translateX.set(rubberband(next, 140));
      } else {
        translateX.set(next <= 140 ? next : 140 + rubberband(next - 140, 120));
      }
    },
    onDeactivate: (e) => {
      const projected = translateX.get() + e.velocityX * 0.12;
      if (!e.canceled && projected > SWIPE_THRESHOLD) {
        scheduleOnRN(Haptics.notificationAsync, Haptics.NotificationFeedbackType.Success);
        if (reduced) {
          translateX.set(0);
          scheduleOnRN(onComplete, id);
        } else {
          translateX.set(
            withTiming(320, { duration: 180 }, (finished) => {
              if (finished) {
                scheduleOnRN(onComplete, id);
              }
            })
          );
        }
      } else {
        translateX.set(
          withSpring(0, {
            duration: 300,
            dampingRatio: 0.85,
            velocity: e.velocityX,
            reduceMotion: ReduceMotion.System,
          })
        );
      }
    },
  });

  const rowAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.get() }],
  }));

  const barColor = BUCKET_BAR_COLORS[bucket];
  const cardBg = isDark ? '#141418' : '#F8FAFC';
  const titleColor = isDark ? '#F8FAFC' : '#0B0B0F';
  const mutedColor = isDark ? '#94A3B8' : '#64748B';
  const dueColor = bucket === 'OVERDUE' ? '#EF4444' : mutedColor;

  return (
    <View style={styles.wrapper}>
      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.card, { backgroundColor: cardBg }, rowAnimatedStyle]}>
          <View style={[styles.edgeBar, { backgroundColor: barColor }]} />
          <Pressable
            onPress={() => {
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              onComplete(id);
            }}
            hitSlop={12}
            style={[styles.checkbox, { borderColor: barColor }]}
            accessibilityRole="checkbox"
            accessibilityLabel={`Mark ${title} as done`}
          />
          <Pressable
            style={styles.content}
            onPress={() => onOpenActions(id)}
          >
            <Text style={[styles.title, { color: titleColor }]} numberOfLines={2}>
              {title}
            </Text>
            <View style={styles.metaRow}>
              <Text style={[styles.categoryTag, { color: mutedColor }]}>
                {category}
              </Text>
              {escalationCount > 0 ? (
                <Text style={styles.nudgeTag}>
                  {`Check-in #${escalationCount}`}
                </Text>
              ) : null}
            </View>
          </Pressable>
          <Pressable onPress={() => onOpenActions(id)} hitSlop={8}>
            <Text style={[styles.dueText, { color: dueColor }]}>{dueLabel}</Text>
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: {
    paddingHorizontal: 16,
    paddingVertical: 5,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    overflow: 'hidden',
    paddingRight: 14,
    minHeight: 62,
  },
  edgeBar: {
    width: 4,
    alignSelf: 'stretch',
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    marginLeft: 12,
    marginRight: 12,
  },
  content: {
    flex: 1,
    paddingVertical: 10,
    gap: 3,
  },
  title: {
    fontSize: 15,
    fontWeight: '500',
    lineHeight: 20,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  categoryTag: {
    fontSize: 12,
    textTransform: 'capitalize',
  },
  nudgeTag: {
    fontSize: 11,
    fontWeight: '600',
    color: '#2563EB',
  },
  dueText: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    marginLeft: 10,
  },
});
