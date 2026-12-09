function webAddress(value, allowBare = false) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) return null;
  const input = value.trim();
  try {
    const url = new URL(allowBare && !/^https?:\/\//i.test(input) ? 'https://' + input : input);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

module.exports = { webAddress };
