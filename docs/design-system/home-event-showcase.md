# Homepage event showcase

The homepage shows a read-only crop of Ovelle’s Electron **Schedule → Day-of roster** screen for the Riverside cleanup. It stays to the right of the original desktop copy and sits below it on mobile. The crop comes from the built renderer with a fixture shift and three example volunteers, after checking one of them in. It preserves the actual app navigation, headings, and row states. The capture fixes the width of its action labels so they stay on one line, without changing the application or recreating its controls for the website.

The homepage ships the frame as a small lossless WebP. The image has a screen-reader description but no active controls, pointer targets, text selection, or drag behavior. CSS sets the slight inward tilt and keeps the photo unobscured. The angle follows the tilted real app window on [Things](https://culturedcode.com/things/), with native chrome kept visible as on [Sketch](https://www.sketch.com/) and a focused working screen as on [Linear](https://linear.app/). The earlier ImageGen study is not served by the site.

## Interaction research for the earlier study

The following references informed the choice to show the day-of roster and illustrate attendance. The homepage no longer implements simulated check-in actions.

| Source | What we adapted |
| --- | --- |
| [Luma guest list](https://help.luma.com/p/managing-your-guest-list) | Keep the event-specific roster in view. Show the aggregate status count without hiding the individual people. |
| [Humanitix](https://help.humanitix.com/en/articles/8896951-how-to-check-in-your-attendees) | Put manual check-in beside the person. Make the resulting state noticeable immediately. |
| [Ticket Tailor](https://help.tickettailor.com/en/articles/5028380-how-to-see-your-check-in-data) | Place attendance next to the event context. Give the tally a prominent visual so it can be read at a glance. |
| [Eventbrite](https://www.eventbrite.com/features/check-in-app/) | Make the next check-in the most prominent action. Confirm completion in context without a modal or separate screen. |
| [GivePulse](https://support.givepulse.com/hc/en-us/articles/206897597-Event-Sign-In) | Treat sign-in as work done for a specific event. Show a coordinator acting on an individual record instead of a generic demo metric. |
| [VolunteerLocal](https://volunteerlocal.zendesk.com/hc/en-us/articles/46627763115163-Check-in-Method-Self-Check-in-out-mobile-app-and-volunteer-profile) | Keep the shift time next to the action surface. Swap the available action as a person moves from expected to on site. |
| [Bloomerang Volunteer](https://intercom.help/bloomerang-0feff2a47ff2/en/articles/12515034-self-check-in-and-check-out-on-the-attendance-kiosk) | Keep arrival and departure distinct. Let people finish the immediate attendance task without sending them to a report. |
| [Planning Center Check-Ins](https://help.planningcenter.com/en/138335-check-ins-data.html) | Count people within a single event. Keep the headcount and each person's status independently readable. |
| [TeamSnap](https://helpme.teamsnap.com/article/660-track-event-availability) | Keep expected attendance separate from actual presence. Give each person a short state that can be scanned quickly. |
| [Notion Calendar](https://www.notion.com/product/calendar) | Use the event date as a strong orientation cue. Keep the calendar context quiet so the event task is clear. |
