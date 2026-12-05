/* Animated "More Trending" marquee. Load AFTER dashboard.css and recommend.css. */
.hl-more { margin-top: 2rem; }

.mq-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 0.6rem;
}
.hl-more .mq-head h4 { margin: 0; }
.mq-toggle {
    background: #262626;
    border: 1px solid #444;
    color: #fff;
    padding: 0.35rem 0.95rem;
    font-size: 0.8rem;
    font-weight: 600;
    border-radius: 999px;
}
.mq-toggle:hover { background: #e50914; border-color: #e50914; transform: none; }
.mq-toggle:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }

/* The window the cards slide through (edges fade out). */
.mq-viewport {
    position: relative;
    overflow: hidden;
    padding: 0.9rem 0 1.1rem;
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 5%, #000 95%, transparent 100%);
            mask-image: linear-gradient(to right, transparent 0, #000 5%, #000 95%, transparent 100%);
}

/* Two identical halves side by side; sliding exactly 50% makes a seamless loop. */
.mq-track {
    display: flex;
    width: max-content;
    animation: mqSlide var(--mq-duration, 50s) linear infinite;
    will-change: transform;
}
/* Default keyframes travel right-to-left; "reverse" makes them travel LEFT -> RIGHT. */
.mq-track.mq-right { animation-direction: reverse; }
@keyframes mqSlide {
    from { transform: translateX(0); }
    to   { transform: translateX(-50%); }
}

/* Pause while the reader hovers, focuses a card, or presses the Pause button. */
.mq-viewport:hover .mq-track,
.mq-viewport:focus-within .mq-track,
.mq-viewport.is-paused .mq-track { animation-play-state: paused; }

/* ---- cards ---- */
.mq-card {
    position: relative;
    flex: 0 0 160px;
    margin-right: 1rem;          /* margin (not gap) keeps both halves exactly equal */
    border-radius: 12px;
    overflow: hidden;
    background: #1b1b1b;
    cursor: pointer;
    transition: transform 0.3s ease, box-shadow 0.3s ease;
}
.mq-card:hover, .mq-card:focus-visible {
    transform: translateY(-6px) scale(1.05);
    box-shadow: 0 10px 24px rgba(229, 9, 20, 0.4);
    z-index: 2;
}
.mq-card:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.mq-card img {
    display: block;
    width: 100%;
    height: 240px;
    object-fit: cover;
    background: #222;
}
.mq-rank {
    position: absolute;
    top: 8px;
    left: 8px;
    z-index: 2;
    background: #e50914;
    color: #fff;
    font-size: 0.72rem;
    font-weight: 800;
    letter-spacing: 0.5px;
    padding: 0.2rem 0.5rem;
    border-radius: 4px;
}
.mq-info {
    position: absolute;
    left: 0; right: 0; bottom: 0;
    padding: 2.4rem 0.65rem 0.65rem;
    background: linear-gradient(to top, rgba(0,0,0,0.95) 25%, rgba(0,0,0,0) 100%);
}
.mq-title {
    margin: 0;
    font-size: 0.88rem;
    font-weight: 700;
    line-height: 1.2;
    color: #fff;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}
.mq-meta { display: block; margin-top: 0.25rem; color: #f5c518; font-size: 0.75rem; font-weight: 600; }

@media (max-width: 650px) {
    .mq-card { flex-basis: 130px; margin-right: 0.8rem; }
    .mq-card img { height: 195px; }
}

/* Reduced motion: no animation, just a normal swipeable row (duplicates hidden). */
@media (prefers-reduced-motion: reduce) {
    .mq-track { animation: none; }
    .mq-viewport { overflow-x: auto; -webkit-mask-image: none; mask-image: none; }
    .mq-card[aria-hidden="true"], .mq-toggle { display: none; }
}