// Sample data only. Everyone and everything here is made up.
const BASE = { x: 800, y: 560 };          // server position on the map
const M_PER_UNIT = 5;                     // map scale, metres per map unit

const GROUPS = [
  { id: 1, name: 'Base crew', admin: 'This server', made: 'Fri 4:10 PM', pub: true },
  { id: 2, name: 'Ridge team', admin: 'This server', made: 'Fri 4:32 PM', pub: true },
  { id: 3, name: 'Lake team', admin: 'This server', made: 'Fri 4:35 PM', pub: true },
  { id: 4, name: 'Harlan family', admin: 'This server', made: 'Sat 8:05 AM', pub: false },
];

const PEOPLE = [
  { id: 'rosa', name: 'Rosa Amaya', g: 1, x: 842, y: 596, rssi: -58, bat: 91, ago: 0 },
  { id: 'dev', name: 'Dev Patel', g: 1, x: 752, y: 522, rssi: -63, bat: 77, ago: 1 },
  { id: 'june', name: 'June Okafor', g: 1, x: 716, y: 640, rssi: -71, bat: 64, ago: 2 },
  { id: 'marc', name: 'Marc Lindqvist', g: 2, x: 1004, y: 398, rssi: -88, bat: 82, ago: 1 },
  { id: 'ines', name: 'Ines Duarte', g: 2, x: 1092, y: 322, rssi: -97, bat: 58, ago: 3 },
  { id: 'theo', name: 'Theo Brandt', g: 2, x: 1246, y: 268, rssi: -118, bat: 34, ago: 42 },
  { id: 'kaya', name: 'Kaya Whitefeather', g: 2, x: 1130, y: 432, rssi: -94, bat: 71, ago: 2 },
  { id: 'sam', name: 'Sam Oyelaran', g: 2, x: 948, y: 300, rssi: -91, bat: 88, ago: 0 },
  { id: 'nils', name: 'Nils Aker', g: 3, x: 566, y: 604, rssi: -84, bat: 69, ago: 1 },
  { id: 'bea', name: 'Bea Castellan', g: 3, x: 548, y: 768, rssi: -93, bat: 80, ago: 4 },
  { id: 'omar', name: 'Omar Haddad', g: 3, x: 398, y: 512, rssi: -102, bat: 45, ago: 6 },
  { id: 'lucy', name: 'Lucy Tran', g: 3, x: 640, y: 832, rssi: -96, bat: 93, ago: 2, hidden: true },
  { id: 'paul', name: 'Paul Harlan', g: 4, x: 930, y: 740, rssi: -79, bat: 73, ago: 1 },
  { id: 'erin', name: 'Erin Harlan', g: 4, x: 1006, y: 790, rssi: -83, bat: 66, ago: 1 },
  { id: 'milo', name: 'Milo', g: 4, x: 1024, y: 758, rssi: -86, bat: 54, ago: 2, tracker: 'Kid' },
  { id: 'biscuit', name: 'Biscuit', g: 4, x: 1120, y: 700, rssi: -99, bat: 12, ago: 3, tracker: 'Pet' },
];

const NOTES = [
  { id: 'n1', x: 890, y: 452, text: 'Tree down', by: 'Marc Lindqvist', at: '10:12 AM', kind: 'warn' },
  { id: 'n2', x: 1060, y: 560, text: 'Searched area B', by: 'Kaya Whitefeather', at: '10:40 AM', kind: 'done' },
  { id: 'n3', x: 640, y: 690, text: 'Creek crossing is high', by: 'Bea Castellan', at: '9:55 AM', kind: 'warn' },
];
const AREA_B = [[1010, 500], [1150, 492], [1190, 560], [1128, 640], [1000, 622]];

const MESSAGES = {
  1: [
    { who: 'rosa', at: '9:02 AM', text: 'Check-in table is open by the flagpole.' },
    { who: null, at: '9:15 AM', text: 'Everyone back at base by 4:00 PM. Sunset is 4:41.', ann: true },
    { who: 'dev', at: '10:21 AM', text: 'Spare batteries are in the blue bin.' },
    { who: 'june', at: '10:44 AM', text: 'Parking lot is full, sending people to the lower field.' },
    { who: null, me: true, at: '10:46 AM', text: 'Thanks June. Dev, can you put a sign out?' },
    { who: 'dev', at: '10:47 AM', text: 'On it.' },
  ],
  2: [
    { who: 'sam', at: '9:40 AM', text: 'At the north junction. Trail is clear so far.' },
    { who: 'marc', at: '10:12 AM', text: 'Tree down just past the bridge. You can step over it.' },
    { who: null, me: true, at: '10:14 AM', text: 'Got it, marked on the map.' },
    { who: 'kaya', at: '10:40 AM', text: 'Area B is done, nothing found. Moving east.' },
    { who: 'ines', at: '10:51 AM', text: 'Has anyone heard from Theo? Last I saw, heading over the saddle.' },
    { who: null, me: true, at: '10:53 AM', text: 'Last heard 42 minutes ago near the summit. Ines, please hold where you are.' },
  ],
  3: [
    { who: 'nils', at: '9:31 AM', text: 'Starting along the east shore.' },
    { who: 'bea', at: '9:55 AM', text: 'Creek crossing is high. Use the footbridge.' },
    { who: 'omar', at: '10:28 AM', text: 'At the west dock. Signal is weak here.' },
    { who: null, me: true, at: '10:30 AM', text: 'Reading you fine, Omar.' },
    { who: 'lucy', at: '10:49 AM', text: 'South inlet checked.' },
  ],
  4: [
    { who: 'paul', at: '9:20 AM', text: 'We are doing the short loop with Milo and Biscuit.' },
    { who: 'erin', at: '10:33 AM', text: 'Snack stop at the picnic tables.' },
    { who: 'erin', at: '10:50 AM', text: 'Biscuit is off again, watching the tracker.' },
  ],
};

const REQUESTS = [
  { name: 'Hannah Voss', dev: 'Heltec V4', g: 2, at: '3 min ago' },
  { name: 'Trail-7F2A', dev: 'Wio Tracker', g: 3, at: '8 min ago' },
];

const GATEWAYS = [
  { id: 'g1', name: 'Base mast', model: 'Heltec V4.3', fw: '0.9.4', up: '3 days 4 h', link: 'USB', heard: '4 s ago', groups: '4 of 4', serves: 9, note: 'Firmware update needed for the group picker' },
  { id: 'g2', name: 'Barn roof', model: 'ThinkNode G3', fw: '0.9.6', up: '22 h', link: 'Wi-Fi', heard: '2 s ago', groups: '4 of 4', serves: 7, note: '' },
];

const HEARD = [
  ['Trail-7F2A', 'Wio Tracker', 'Base mast', -89, '1 min ago', 'Asking to join'],
  ['Hannah Voss', 'Heltec V4', 'Barn roof', -92, '3 min ago', 'Asking to join'],
  ['Trail-03BC', 'Heltec V4', 'Barn roof', -104, '11 min ago', 'Not in a group'],
  ['Trail-91D0', 'ThinkNode M1', 'Base mast', -110, '26 min ago', 'Not in a group'],
];

const BACKUPS = [
  ['Today, 3:00 AM', '18.2 MB', 'Complete'],
  ['Yesterday, 3:00 AM', '17.9 MB', 'Complete'],
  ['Friday, 3:00 AM', '16.4 MB', 'Complete'],
];
