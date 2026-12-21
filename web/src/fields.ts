// For a text field that takes no contact details: iPhone Safari may offer contact AutoFill in any field it does not
// take for a search field, autocomplete="off" or not.
export const NO_AUTOFILL = { name: "search", autoComplete: "off" } as const;
