if (typeof window === 'undefined') {
    // Force global definition for libraries that strictly check 'window'
    self.window = self;
    // Also try var assignment in global scope
    // eslint-disable-next-line no-global-assign
    try { globalThis.window = globalThis; } catch (e) { }
}
