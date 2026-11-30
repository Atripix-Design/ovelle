# Homepage event showcase

The homepage depicts Ovelle’s Electron **Schedule → Day-of roster** screen for the Riverside cleanup. The fixture roster represents two volunteers on site and one still expected. Its navigation icons and button components are the same assets and components used by the desktop app. The browser builds the window from text and elements instead of displaying a capture. This lets the roster rebalance the name and role columns, tighten the height of each data row, and keep attendance beside the action. At narrow widths, the role stacks under the name and the illustration omits two incidental tabs to keep the selected view visible.

The illustration acts like a screenshot. Its outer figure exposes a single screen-reader description, and the inner markup is inert and hidden from the accessibility tree. It accepts no clicks, focus, selection, or dragging and has no data connection. CSS sets the slight inward tilt and keeps the photo unobscured. The framing follows the tilted real app window on [Things](https://culturedcode.com/things/), with desktop chrome kept visible as on [Sketch](https://www.sketch.com/). Neither the earlier image-generation study nor the earlier raster capture is served by the site.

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
