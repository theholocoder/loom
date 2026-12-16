export default {
  rules: {},
  overrides: [
    {
      files: ['apps/client/src/renderer/popover.css'],
      rules: {
        'color-no-hex': true,
        'function-disallowed-list': ['rgb', 'rgba', 'hsl', 'hsla'],
      },
    },
  ],
};
