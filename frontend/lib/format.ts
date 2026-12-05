export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
}

export function shareCountLabel(count: number): string {
  if (count <= 0) return "Private";
  if (count === 1) return "Shared with 1 person";
  return `Shared with ${count} people`;
}
