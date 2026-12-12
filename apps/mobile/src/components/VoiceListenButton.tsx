import { useEffect, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';

interface VoiceListenButtonProps {
  isListening: boolean;
  onToggleListen: () => void;
  accentColor?: string;
  isDark: boolean;
}

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

export function VoiceListenButton({
  isListening,
  onToggleListen,
  accentColor = '#2563EB',
  isDark,
}: VoiceListenButtonProps) {
  const reduced = useReducedMotion();
  const pressScale = useSharedValue(1);
  const pulseScale = useSharedValue(1);
  const pulseOpacity = useSharedValue(0);

  useEffect(() => {
    if (isListening && !reduced) {
      pulseScale.set(1);
      pulseOpacity.set(0.35);
      pulseScale.set(
        withRepeat(withTiming(1.38, { duration: 1100, easing: EASE_OUT }), -1, false)
      );
      pulseOpacity.set(
        withRepeat(withTiming(0, { duration: 1100, easing: EASE_OUT }), -1, false)
      );
    } else {
      pulseScale.set(withTiming(1, { duration: 180, easing: EASE_OUT }));
      pulseOpacity.set(withTiming(isListening ? 0.25 : 0, { duration: 180, easing: EASE_OUT }));
    }
  }, [isListening, reduced, pulseOpacity, pulseScale]);

  const buttonAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pressScale.get() }],
  }));

  const ringAnimatedStyle = useAnimatedStyle(() => ({
    opacity: pulseOpacity.get(),
    transform: [{ scale: pulseScale.get() }],
  }));

  const label = useMemo(
    () => (isListening ? 'Listening...' : 'Tap to Speak'),
    [isListening]
  );

  const handlePressIn = () => {
    pressScale.set(withTiming(0.97, { duration: 120, easing: EASE_OUT }));
  };

  const handlePressOut = () => {
    pressScale.set(
      withSpring(1, {
        duration: 280,
        dampingRatio: 1,
        reduceMotion: ReduceMotion.System,
      })
    );
  };

  const handlePress = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onToggleListen();
  };

  const surfaceBg = isListening
    ? accentColor
    : isDark
      ? '#FFFFFF'
      : '#0B0B0F';
  const textColor = isListening
    ? '#FFFFFF'
    : isDark
      ? '#0B0B0F'
      : '#FFFFFF';

  return (
    <View style={styles.container}>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.pulseRing,
          { backgroundColor: accentColor },
          ringAnimatedStyle,
        ]}
      />
      <Pressable
        onPress={handlePress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        hitSlop={12}
        pressRetentionOffset={16}
        accessibilityRole="button"
        accessibilityLabel={isListening ? 'Stop voice capture' : 'Start voice capture'}
      >
        <Animated.View
          style={[
            styles.button,
            { backgroundColor: surfaceBg },
            buttonAnimatedStyle,
          ]}
        >
          <View
            style={[
              styles.micDot,
              { backgroundColor: isListening ? '#FFFFFF' : accentColor },
            ]}
          />
          <Text style={[styles.label, { color: textColor }]}>{label}</Text>
        </Animated.View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  pulseRing: {
    position: 'absolute',
    width: 176,
    height: 176,
    borderRadius: 88,
  },
  button: {
    width: 176,
    height: 176,
    borderRadius: 88,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  micDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
  },
  label: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.3,
  },
});
