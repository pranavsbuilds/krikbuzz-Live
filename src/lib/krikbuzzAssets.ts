// Krikbuzz Live — Typed Team Data, Official Logos (Indigo Ledger uses src/app/indigo-ledger-theme.css)

export type TeamId = "csk" | "mi" | "rcb" | "kkr" | "srh" | "rr" | "dc" | "pbks";

export interface TeamConfig {
  id: TeamId;
  name: string;
  shortName: string;
  color: string;
  ink: string;
  captain: string;
  logo: string;
  fallbackLogo: string;
  batsmen: readonly string[];
  bowlers: readonly string[];
}

export const TEAMS: Record<TeamId, TeamConfig> = {
  "csk": {
    "id": "csk",
    "name": "Chennai Super Kings",
    "shortName": "CSK",
    "color": "#F9CD05",
    "ink": "#1e1b02",
    "captain": "Ruturaj Gaikwad",
    "logo": "/team-logos/csk.svg", "fallbackLogo": "/team-logos/csk.svg",
    "batsmen": [
      "Ruturaj Gaikwad",
      "Sanju Samson",
      "Shivam Dube",
      "Dewald Brevis",
      "Sarfaraz Khan",
      "Nitish Rana"
    ],
    "bowlers": [
      "Noor Ahmad",
      "Rahul Chahar",
      "Mukesh Choudhary",
      "Avesh Khan",
      "Tushar Deshpande"
    ]
  },
  "mi": {
    "id": "mi",
    "name": "Mumbai Indians",
    "shortName": "MI",
    "color": "#004BA0",
    "ink": "#ffffff",
    "captain": "Suryakumar Yadav",
    "logo": "/team-logos/mi.svg", "fallbackLogo": "/team-logos/mi.svg",
    "batsmen": [
      "Rohit Sharma",
      "Suryakumar Yadav",
      "Tilak Varma",
      "Quinton de Kock",
      "Ryan Rickelton",
      "Naman Dhir"
    ],
    "bowlers": [
      "Jasprit Bumrah",
      "Arshdeep Singh",
      "Matheesha Pathirana",
      "Mitchell Santner",
      "Shardul Thakur"
    ]
  },
  "rcb": {
    "id": "rcb",
    "name": "Royal Challengers Bengaluru",
    "shortName": "RCB",
    "color": "#EC1C24",
    "ink": "#ffffff",
    "captain": "Rajat Patidar",
    "logo": "/team-logos/rcb.svg", "fallbackLogo": "/team-logos/rcb.svg",
    "batsmen": [
      "Virat Kohli",
      "Rajat Patidar",
      "Phil Salt",
      "Devdutt Padikkal",
      "Jitesh Sharma",
      "Tim David"
    ],
    "bowlers": [
      "Josh Hazlewood",
      "Bhuvneshwar Kumar",
      "Krunal Pandya",
      "Yash Dayal",
      "Suyash Sharma"
    ]
  },
  "kkr": {
    "id": "kkr",
    "name": "Kolkata Knight Riders",
    "shortName": "KKR",
    "color": "#3A225D",
    "ink": "#fde68a",
    "captain": "Rinku Singh",
    "logo": "/team-logos/kkr.svg", "fallbackLogo": "/team-logos/kkr.svg",
    "batsmen": [
      "Rinku Singh",
      "Angkrish Raghuvanshi",
      "Manish Pandey",
      "Finn Allen",
      "Rovman Powell",
      "Rahul Tripathi"
    ],
    "bowlers": [
      "Sunil Narine",
      "Varun Chakaravarthy",
      "Harshit Rana",
      "Vaibhav Arora",
      "Anukul Roy"
    ]
  },
  "srh": {
    "id": "srh",
    "name": "Sunrisers Hyderabad",
    "shortName": "SRH",
    "color": "#FF822A",
    "ink": "#1a0c02",
    "captain": "Pat Cummins",
    "logo": "/team-logos/srh.svg", "fallbackLogo": "/team-logos/srh.svg",
    "batsmen": [
      "Abhishek Sharma",
      "Ishan Kishan",
      "Heinrich Klaasen",
      "Shimron Hetmyer",
      "Shai Hope",
      "Nitish Kumar Reddy"
    ],
    "bowlers": [
      "Pat Cummins",
      "T Natarajan",
      "Khaleel Ahmed",
      "Nathan Ellis",
      "Brydon Carse"
    ]
  },
  "rr": {
    "id": "rr",
    "name": "Rajasthan Royals",
    "shortName": "RR",
    "color": "#EA1A85",
    "ink": "#ffffff",
    "captain": "Riyan Parag",
    "logo": "/team-logos/rr.svg", "fallbackLogo": "/team-logos/rr.svg",
    "batsmen": [
      "Yashasvi Jaiswal",
      "Riyan Parag",
      "Dhruv Jurel",
      "Vaibhav Suryavanshi",
      "Donovan Ferreira",
      "Shubham Dubey"
    ],
    "bowlers": [
      "Jofra Archer",
      "Mohammed Shami",
      "Ravi Bishnoi",
      "Ravindra Jadeja",
      "Sandeep Sharma"
    ]
  },
  "dc": {
    "id": "dc",
    "name": "Delhi Capitals",
    "shortName": "DC",
    "color": "#0078BC",
    "ink": "#ffffff",
    "captain": "KL Rahul",
    "logo": "/team-logos/dc.svg", "fallbackLogo": "/team-logos/dc.svg",
    "batsmen": [
      "KL Rahul",
      "Rishabh Pant",
      "David Miller",
      "Tristan Stubbs",
      "Prithvi Shaw",
      "Ashutosh Sharma"
    ],
    "bowlers": [
      "Axar Patel",
      "Mukesh Kumar",
      "Lungi Ngidi",
      "Jaydev Unadkat",
      "Kyle Jamieson"
    ]
  },
  "pbks": {
    "id": "pbks",
    "name": "Punjab Kings",
    "shortName": "PBKS",
    "color": "#ED1B24",
    "ink": "#ffffff",
    "captain": "Shreyas Iyer",
    "logo": "/team-logos/pbks.svg", "fallbackLogo": "/team-logos/pbks.svg",
    "batsmen": [
      "Shreyas Iyer",
      "Prabhsimran Singh",
      "Priyansh Arya",
      "Shashank Singh",
      "Marcus Stoinis",
      "Hardik Pandya"
    ],
    "bowlers": [
      "Yuzvendra Chahal",
      "Trent Boult",
      "Marco Jansen",
      "Harpreet Brar",
      "Akash Deep"
    ]
  }
};

export const TEAM_LIST: TeamConfig[] = Object.values(TEAMS);

export function getTeamById(id: TeamId): TeamConfig {
  return TEAMS[id];
}
