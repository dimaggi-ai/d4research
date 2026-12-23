export function planTraversal(settings, selection) {
  if (!settings.length) throw new Error("No settings routes discovered");
  const available = new Set([...settings, "/usage"]);
  if (selection === undefined) return { focused: false, routes: [...available] };
  const routes = [...new Set(selection.split(",").map((value) => value.trim()))];
  if (routes.some((route) => !available.has(route))) {
    throw new Error(
      "QA_ROUTES contains an empty or unknown route. Check --list-routes with QA_ROUTES unset.",
    );
  }
  return { focused: true, routes };
}

export function summarizeTraversal(plan, requiredMainSurfaces, observed) {
  const missingRoutes = plan.routes.filter((route) => !observed.visitedRoutes.has(route));
  const missingMainSurfaces = plan.focused
    ? []
    : requiredMainSurfaces.filter((surface) => !observed.mainSurfaces.get(surface));
  const traversed =
    observed.traversalCompleted &&
    !observed.stopping &&
    missingRoutes.length === 0 &&
    missingMainSurfaces.length === 0;
  const scopeComplete = traversed && observed.coverageGaps.length === 0;
  return {
    runCompleted: !plan.focused && traversed,
    complete: !plan.focused && scopeComplete,
    scopeComplete,
    missingRoutes,
    missingMainSurfaces,
    exitCode: observed.failures ? 1 : scopeComplete ? 0 : 2,
  };
}
