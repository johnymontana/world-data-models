// A static site with no server: every page is prerendered to a shell and all
// work happens in the tab (workers and OPFS do not exist during prerender).
export const prerender = true;
export const ssr = false;
