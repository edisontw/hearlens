export function classifyProviderEvents(events) {
  const items = Array.isArray(events) ? events : [];
  const completedPreviews = items.filter(item => item?.event === "partial-preview-complete");
  return {
    completedPreviews,
    previewsWithText: completedPreviews.filter(item => /\btext=present\b/.test(String(item.detail || ""))),
    skippedPreviews: items.filter(item => item?.event === "partial-preview-skipped"),
    finalSegments: items.filter(item => item?.event === "segment-complete" &&
      /\bkind=final\b/.test(String(item.detail || ""))),
  };
}
