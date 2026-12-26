/**
 * Every address in brackets becomes a link that shows only its host.
 *
 * @param {string} text
 * @returns {HTMLElement}
 */
export function createAttribution(text) {
  const element = document.createElement('span');
  const parts = text.split(/\((https?:\/\/[^)\s]+)\)/);
  element.append(
    ...parts.map((part, index) => {
      if (index % 2 === 0) {
        return part;
      }

      const link = document.createElement('a');
      link.href = part;
      link.textContent = `(${new URL(part).host})`;
      return link;
    }),
  );
  return element;
}
