// Pointer-driven 3D tilt for the home page cards. Disabled for touch and reduced motion.
export function initTilt(root = document) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (window.matchMedia('(pointer: coarse)').matches) return;
  const cards = root.querySelectorAll('.card-3d');
  for (const card of cards) {
    let frame = 0;
    let last = { px: 0.5, py: 0.5 };
    card.addEventListener('pointermove', (e) => {
      const r = card.getBoundingClientRect();
      if (!r.width || !r.height) return;
      last = { px: (e.clientX - r.left) / r.width, py: (e.clientY - r.top) / r.height };
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const px = Math.min(1, Math.max(0, last.px));
        const py = Math.min(1, Math.max(0, last.py));
        card.style.setProperty('--mx', (px * 100).toFixed(1) + '%');
        card.style.setProperty('--my', (py * 100).toFixed(1) + '%');
        card.style.setProperty('--ry', ((px - 0.5) * 9).toFixed(2) + 'deg');
        card.style.setProperty('--rx', ((0.5 - py) * 7).toFixed(2) + 'deg');
      });
    });
    card.addEventListener('pointerleave', () => {
      card.style.setProperty('--ry', '0deg');
      card.style.setProperty('--rx', '0deg');
      card.style.setProperty('--mx', '50%');
      card.style.setProperty('--my', '0%');
    });
  }

  const stack = root.querySelector('.poster-stack');
  if (stack) {
    stack.addEventListener('pointermove', (e) => {
      const r = stack.getBoundingClientRect();
      const dx = (e.clientX - r.left) / r.width - 0.5;
      const dy = (e.clientY - r.top) / r.height - 0.5;
      stack.style.transform = `perspective(1200px) rotateY(${(-10 + dx * 6).toFixed(2)}deg) rotateX(${(5 - dy * 5).toFixed(2)}deg)`;
    });
    stack.addEventListener('pointerleave', () => {
      stack.style.transform = '';
    });
  }
}
