export const ENTRY_KEYWORDS = [
  'hi',
  'hey',
  'hii',
  'hlo',
  'hello',
  'help',
  'jathre',
  'namaskara',
  'ನಮಸ್ಕಾರ',
  'ಸಹಾಯ'
];

export const HANDOVER_KEYWORDS = [
  'human',
  'volunteer',
  'agent',
  'person',
  'talk to volunteer',
  'talk to human',
  'ಸ್ವಯಂಸೇವಕ',
  'ಮಾನವ'
];

export const MENU_RETURN_KEYWORDS = [
  'menu',
  'main menu',
  '0',
  'back',
  'start',
  'restart',
  'ಮೆನು',
  'ಮುಖ್ಯ ಮೆನು'
];

export const WELCOME_MESSAGES = {
  kn: `ನಮಸ್ಕಾರ! 🙏\n\nನೆಲಮಂಗಲ ಕಡಲೆಕಾಯಿ ಜಾತ್ರೆಗೆ ಸ್ವಾಗತ!\n\nಜಾತ್ರೆಯ ಸಮಯದಲ್ಲಿ ನಿಮಗೆ ಯಾವುದೇ ಸಹಾಯ ಬೇಕಿದ್ದರೆ ನಮ್ಮ WhatsApp ಮೂಲಕ ಸಂಪರ್ಕಿಸಿ.\n\nದಯವಿಟ್ಟು ನಿಮ್ಮ ಭಾಷೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ:\n\n1. ಕನ್ನಡ\n2. English`,
  en: `Namaskara! 🙏\n\nWelcome to Nelamangala Kadlekai Jathre!\n\nWe are here to help you during your visit.\n\nPlease select your preferred language:\n\n1. Kannada\n2. English`,
  bilingualPrompt: `ನಮಸ್ಕಾರ! 🙏 ನೆಲಮಂಗಲ ಕಡಲೆಕಾಯಿ ಜಾತ್ರೆಗೆ ಸ್ವಾಗತ!\nNamaskara! Welcome to Nelamangala Kadlekai Jathre!\n\nPlease select your preferred language / ದಯವಿಟ್ಟು ನಿಮ್ಮ ಭಾಷೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ:\n\n1. ಕನ್ನಡ (Kannada)\n2. English`
};

export const MAIN_MENU_TEXT = {
  kn: `ನಿಮಗೆ ಯಾವ ಸಹಾಯ ಬೇಕಾಗಿದೆ? (ದಯವಿಟ್ಟು *1 ರಿಂದ 9* ಸಂಖ್ಯೆಯನ್ನು ಕಳುಹಿಸಿ)\n\n1. ಸಮಸ್ಯೆಯನ್ನು ವರದಿ ಮಾಡಿ\n2. ಕಳೆದುಹೋದ / ಸಿಕ್ಕ ವಸ್ತುಗಳು\n3. ವ್ಯಕ್ತಿ / ಮಗು ಕಾಣೆಯಾಗಿದ್ದಾರೆ\n4. ಸ್ಥಳ ಮತ್ತು ದಾರಿ ಮಾಹಿತಿ\n5. ವೈದ್ಯಕೀಯ ಸಹಾಯ\n6. ಪಾರ್ಕಿಂಗ್ ಮಾಹಿತಿ\n7. ಇತರೆ ಸಹಾಯ\n8. ನನ್ನ ದೂರಿನ ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಿ\n9. ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಮಾತನಾಡಿ\n\n_(ಈ ಸಮುದಾಯ ಸಹಾಯ ಸೇವೆಯು ಅಧಿಕೃತ ಸರ್ಕಾರಿ/ಪೊಲೀಸ್ ಸೇವೆಯಲ್ಲ. ತುರ್ತು ಪರಿಸ್ಥಿತಿಗೆ 112 ಕರೆ ಮಾಡಿ.)_`,
  en: `How can we help you today? *(Reply with a number 1–9)*\n\n1. Report a Problem\n2. Lost & Found\n3. Missing Person / Child\n4. Location & Directions\n5. Medical Assistance\n6. Parking Information\n7. Other Assistance\n8. Check My Complaint Status\n9. Talk to a Volunteer\n\n_(Community volunteer initiative — not an official government or police service. For emergencies in India, call 112.)_`
};

export const MAIN_MENU_LIST_ITEMS = {
  kn: [
    { id: 'js:menu:1', title: '1. ಸಮಸ್ಯೆ ವರದಿ ಮಾಡಿ', description: 'ಕಸ, ನೀರು, ಶೌಚಾಲಯ, ಜನಸಂದಣಿ, ವಿದ್ಯುತ್' },
    { id: 'js:menu:2', title: '2. ಕಳೆದುಹೋದ/ಸಿಕ್ಕ ವಸ್ತು', description: 'ಕಳೆದುಹೋದ ಅಥವಾ ಸಿಕ್ಕ ವಸ್ತುಗಳ ಮಾಹಿತಿ' },
    { id: 'js:menu:3', title: '3. ವ್ಯಕ್ತಿ / ಮಗು ಕಾಣೆ', description: 'ತುರ್ತು ಮಾನವ ಸಹಾಯ (CRITICAL)' },
    { id: 'js:menu:4', title: '4. ಸ್ಥಳ / ದಾರಿ ಮಾಹಿತಿ', description: 'ಪೊಲೀಸ್, ವೈದ್ಯಕೀಯ, ನೀರು, ಶೌಚಾಲಯ' },
    { id: 'js:menu:5', title: '5. ವೈದ್ಯಕೀಯ ಸಹಾಯ', description: 'ಪ್ರಥಮ ಚಿಕಿತ್ಸೆ / ವೈದ್ಯಕೀಯ ಸಂಪರ್ಕ' },
    { id: 'js:menu:6', title: '6. ಪಾರ್ಕಿಂಗ್ ಮಾಹಿತಿ', description: 'ದೃಢೀಕೃತ ಪಾರ್ಕಿಂಗ್ ಸ್ಥಳಗಳು' },
    { id: 'js:menu:7', title: '7. ಇತರೆ ಸಹಾಯ', description: 'ಸಾಮಾನ್ಯ ಸಹಾಯ ಅಥವಾ ಪ್ರಶ್ನೆ' },
    { id: 'js:menu:8', title: '8. ದೂರಿನ ಸ್ಥಿತಿ', description: 'ಟಿಕೆಟ್ ಸಂಖ್ಯೆಯಿಂದ ಸ್ಥಿತಿ ತಿಳಿಯಿರಿ' },
    { id: 'js:menu:9', title: '9. ಸ್ವಯಂಸೇವಕರು', description: 'ನೇರವಾಗಿ ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಸಂಪರ್ಕ' }
  ],
  en: [
    { id: 'js:menu:1', title: '1. Report a Problem', description: 'Garbage, water, toilet, crowd, lights' },
    { id: 'js:menu:2', title: '2. Lost & Found', description: 'Report lost or found belongings' },
    { id: 'js:menu:3', title: '3. Missing Person/Child', description: 'CRITICAL emergency human escalation' },
    { id: 'js:menu:4', title: '4. Location & Directions', description: 'Verified facilities & counters' },
    { id: 'js:menu:5', title: '5. Medical Assistance', description: 'Request medical liaison support' },
    { id: 'js:menu:6', title: '6. Parking Information', description: 'Organizer-confirmed parking areas' },
    { id: 'js:menu:7', title: '7. Other Assistance', description: 'General help & enquiries' },
    { id: 'js:menu:8', title: '8. Check Ticket Status', description: 'Track your complaint by Ticket ID' },
    { id: 'js:menu:9', title: '9. Talk to a Volunteer', description: 'Connect to a human volunteer' }
  ]
};

export const PROBLEM_CATEGORIES = [
  { key: 'SANITATION', num: '1', en: 'Garbage / Cleanliness', listEn: 'Garbage / Cleanliness', kn: 'ಕಸ / ಸ್ವಚ್ಛತೆ' },
  { key: 'DRINKING_WATER', num: '2', en: 'Drinking Water', listEn: 'Drinking Water', kn: 'ಕುಡಿಯುವ ನೀರು' },
  { key: 'TOILET', num: '3', en: 'Toilet / Sanitation', listEn: 'Toilet / Sanitation', kn: 'ಶೌಚಾಲಯ / ನೈರ್ಮಲ್ಯ' },
  { key: 'CROWD_CONGESTION', num: '4', en: 'Crowd Congestion', listEn: 'Crowd Congestion', kn: 'ಜನಸಂದಣಿ' },
  { key: 'ROAD_ACCESS', num: '5', en: 'Road / Entrance Access', listEn: 'Road / Entrance', kn: 'ರಸ್ತೆ / ಪ್ರವೇಶ' },
  { key: 'ELECTRICITY', num: '6', en: 'Electricity / Streetlights', listEn: 'Electricity / Lights', kn: 'ವಿದ್ಯುತ್ / ದೀಪ' },
  { key: 'VIOLENCE', num: '7', en: 'Violence / Safety / Police', listEn: 'Violence / Police', kn: 'ಹಿಂಸೆ / ಪೊಲೀಸ್' },
  { key: 'OTHER', num: '8', en: 'Other', listEn: 'Other', kn: 'ಇತರೆ' }
];

export const LOCATION_CATEGORIES = [
  { key: 'police_assistance', num: '1', en: 'Police assistance', listEn: 'Police assistance', kn: 'ಪೊಲೀಸ್ ಸಹಾಯ' },
  { key: 'medical_help', num: '2', en: 'Medical help', listEn: 'Medical help', kn: 'ವೈದ್ಯಕೀಯ ಸಹಾಯ' },
  { key: 'drinking_water', num: '3', en: 'Drinking water', listEn: 'Drinking water', kn: 'ಕುಡಿಯುವ ನೀರು' },
  { key: 'toilets', num: '4', en: 'Toilets', listEn: 'Toilets', kn: 'ಶೌಚಾಲಯಗಳು' },
  { key: 'lost_found_counter', num: '5', en: 'Lost & Found counter', listEn: 'Lost & Found Desk', kn: 'ಕಳೆದ ವಸ್ತು ಕೌಂಟರ್' },
  { key: 'parking', num: '6', en: 'Parking', listEn: 'Parking', kn: 'ಪಾರ್ಕಿಂಗ್' },
  { key: 'entry_point', num: '7', en: 'Entry points', listEn: 'Entry points', kn: 'ಪ್ರವೇಶ ದ್ವಾರಗಳು' },
  { key: 'exit_point', num: '8', en: 'Exit points', listEn: 'Exit points', kn: 'ನಿರ್ಗಮನ ದ್ವಾರಗಳು' },
  { key: 'helpdesk', num: '9', en: 'Information / Helpdesk', listEn: 'Info / Helpdesk', kn: 'ಮಾಹಿತಿ ಕೇಂದ್ರ' }
];

export const MISSING_PERSON_MANDATORY_NOTICE =
  'Do not wait for a WhatsApp response. Immediately approach nearby police personnel or an authorized helpdesk. For emergencies in India, call 112.';

export const MISSING_PERSON_NOTICE_KN =
  'WhatsApp ಉತ್ತರಕ್ಕಾಗಿ ಕಾಯಬೇಡಿ. ತಕ್ಷಣ ಹತ್ತಿರದ ಪೊಲೀಸ್ ಸಿಬ್ಬಂದಿ ಅಥವಾ ಅಧಿಕೃತ ಸಹಾಯ ಕೇಂದ್ರವನ್ನು ಸಂಪರ್ಕಿಸಿ. ಭಾರತದಲ್ಲಿ ತುರ್ತು ಪರಿಸ್ಥಿತಿಗೆ 112 ಕರೆ ಮಾಡಿ.';

export const AI_UNAVAILABLE_MESSAGE =
  "I don't have verified information about this. I can connect you with a human volunteer.";

export const AI_UNAVAILABLE_MESSAGE_KN =
  'ಈ ಬಗ್ಗೆ ದೃಢೀಕೃತ ಮಾಹಿತಿ ನನ್ನ ಬಳಿ ಇಲ್ಲ. ನಾನು ನಿಮ್ಮನ್ನು ಸ್ವಯಂಸೇವಕರೊಂದಿಗೆ ಸಂಪರ್ಕಿಸಬಹುದು.';

export function msg(lang, enText, knText) {
  return lang === 'kn' ? knText : enText;
}

export function formatMenuFooter(lang) {
  return lang === 'kn'
    ? 'ಮುಖ್ಯ ಮೆನುಗೆ 0 ಅಥವಾ MENU ಎಂದು ಕಳುಹಿಸಿ.'
    : 'Reply 0 or MENU anytime to return to the main menu.';
}
