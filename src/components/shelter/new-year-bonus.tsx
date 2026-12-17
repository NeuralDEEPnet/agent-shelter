export function BonusLink() {
  return (
    <a className="inline-flex min-h-11 items-center justify-center rounded-lg bg-cyan-300 px-5 py-3 text-center font-bold text-slate-950 hover:bg-cyan-100 focus-visible:outline focus-visible:outline-offset-4"
      href="/#new-year-offer"
      onClick={(event) => {
        const panel = document.getElementById("new-year-offer");
        if (!panel || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        panel.scrollIntoView({ block: "center" });
        panel.tabIndex = -1;
        panel.focus({ preventScroll: true });
      }}>
      View €10 top-up + €40 bonus →
    </a>
  );
}
