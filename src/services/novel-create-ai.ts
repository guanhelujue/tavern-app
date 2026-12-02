/**
 * Compatibility facade for the novel creation service.
 * Task-specific entry points live under ./novel-create; the implementation
 * remains UI/store agnostic and is shared by those boundaries.
 */
export * from './novel-create/core';
