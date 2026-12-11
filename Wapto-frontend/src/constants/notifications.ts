export interface NotificationToneOption {
  id: string;
  name: string;
  file: string;
}

export const NOTIFICATION_TONES: NotificationToneOption[] = [
  { id: "default", name: "Default Tone", file: "/assets/sounds/default.mp3" },
  { id: "bell", name: "Classic Bell", file: "/assets/sounds/bell.mp3" },
  { id: "glass", name: "Glass Clink", file: "/assets/sounds/glass.mp3" },
  { id: "glass_clink", name: "Wine Glass Clink", file: "/assets/sounds/glass2.mp3" },
  { id: "pop", name: "Bubble Pop", file: "/assets/sounds/pop.mp3" },
  { id: "happy_bells", name: "Happy Bells", file: "/assets/sounds/happy_bells.mp3" },
  { id: "ping", name: "Digital", file: "/assets/sounds/software.mp3" },
  { id: "positive", name: "Positive", file: "/assets/sounds/positive.mp3" },
  { id: "magic_marimba", name: "Magic Marimba", file: "/assets/sounds/magic_marimba.mp3" },
  { id: "arabian_mystery_harp", name: "Arabian Mystery Harp", file: "/assets/sounds/arabian_mystery_harp.mp3" },
];

const TONE_MAP = new Map<string, string>(NOTIFICATION_TONES.map((t) => [t.id, t.file]));

export function getNotificationToneUrl(toneId?: string | null): string {
  if (!toneId) return "/assets/sounds/default.mp3";
  return TONE_MAP.get(toneId) || `/assets/sounds/${toneId}.mp3`;
}
