// Shapes shared by /api/my-time/* and components/dashboard/MyTimeEntries.tsx.
// Client-safe: no server imports.

/** A time entry that exists in NetSuite (timebill, timetype 'A'), the user's own. */
export interface MyTimeEntry {
  id:             number;
  date:           string;          // YYYY-MM-DD
  projectId:      number;
  projectName:    string;
  taskId:         number | null;
  taskName:       string | null;
  hours:          number;
  memo:           string;
  isBillable:     boolean;
  approvalStatus: string;          // NetSuite's label, e.g. "Pending Approval"
  /** Approved or rejected entries can't be changed from here. */
  locked:         boolean;
}

export interface MyTimeProject {
  id:         number;
  name:       string;              // "<customer> : <project>"
  customerId: number | null;
  /** job.custentity_ceba_is_billable — the default for the Billable box. */
  billable:   boolean;
  /** Logged to in the last 90 days — listed first. */
  recent:     boolean;
}

export interface MyTimeTask {
  id:    number;
  title: string;
}

/** What the browser sends to create (POST) or change (PATCH) an entry. */
export interface MyTimeInput {
  date:       string;
  projectId:  number;
  taskId:     number;
  hours:      number;
  memo:       string;
  isBillable: boolean;
  /** Google Calendar event this entry came from, so it isn't logged twice. */
  calendarEventId?:  string | null;
  /** Its recurring series, so next week's occurrence pre-fills project + task. */
  recurringEventId?: string | null;
}

export interface MyTimeMeeting {
  eventId:          string;
  recurringEventId: string | null;
  title:            string;
  start:            string;        // ISO datetime
  end:              string;
  date:             string;        // YYYY-MM-DD, local to the event's own start
  minutes:          number;
  externalDomains:  string[];
  attendeeCount:    number;
  /** NetSuite timebill ids already logged from this event. */
  loggedEntryIds:   number[];
  suggestion: {
    projectId: number;
    taskId:    number | null;
    /** "series": you logged this recurring meeting before. "domain": attendee email domains. */
    source:    "series" | "domain";
  } | null;
}
