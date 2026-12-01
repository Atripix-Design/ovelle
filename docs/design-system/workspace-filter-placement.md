# Workspace filter placement

Organization switching belongs in the window header because it changes the
entire workspace. Program and service location use the same selected dataset
across the app, but their placement follows the job on each page.

- **Today** pairs the selected dataset with the date above the overview.
- **Volunteers** keeps search and List/Cards together, with Program and Service
  location alongside them. Readiness shows the dataset for the whole queue, not
  when the user drills into a specific volunteer or shift.
- **Schedule** puts Program and Service location next to the calendar display
  controls. An open roster or coverage view uses the chosen shift as its
  context. At compact widths the week scrolls within the calendar so shift
  names stay readable. Agenda remains an explicit alternative.
- **Service hours** places Program and Service location with the queue tabs
  above the results and the selected submission.
- **Giving** keeps gift status with Recent gifts. **Administration** manages
  organization structure without narrowing it to the active program or site.
- **Homepage** shows a read-only sample roster. Its heading names the shift
  and summarizes the sample attendance.

Where only one value applies, show it as text. Use a labeled Select when there
is a choice. Keep selectors outside the loading state of the results they
control so switching scope does not take away keyboard focus.

Run `npm run check:workspace-filters` against the built renderer to exercise a
multi-organization fixture. Set `OVELLE_FILTER_SCREENSHOTS` to capture desktop
and compact viewport screenshots for visual review.
