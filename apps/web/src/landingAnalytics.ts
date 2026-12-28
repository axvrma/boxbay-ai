const landing = "https://boxbay-ai.axvrma.com/";
type TagWindow = Window & {
  dataLayer?: IArguments[];
  gtag?: (...args: unknown[]) => void;
};

let ready: Promise<void> | undefined;
let configured = false;

export function startLandingAnalytics(value?: string) {
  const id = value?.trim();
  const w = window as TagWindow;
  const onLanding = () => w.location.origin + "/" === landing && w.location.pathname === "/";
  if (!id || !/^G-[A-Z0-9]{10}$/.test(id) || !onLanding()) return;

  let active = true;
  Object.assign(w, { [`ga-disable-${id}`]: false });
  if (!ready) {
    w.dataLayer ??= [];
    w.gtag ??= function () {
      // Google tag uses the Arguments object to distinguish commands from data.
      // eslint-disable-next-line prefer-rest-params
      w.dataLayer?.push(arguments);
    };
    w.gtag("js", new Date());
    ready = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.async = true;
      script.src = "https://www.googletagmanager.com/gtag/js?id=" + id;
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        ready = undefined;
        reject(new Error("Analytics unavailable"));
      };
      document.head.appendChild(script);
    });
  }

  void ready.then(() => {
    if (!active || !onLanding()) return;
    if (!configured) {
      w.gtag?.("config", id, { send_page_view: false });
      configured = true;
    }
    w.gtag?.("event", "page_view", {
      send_to: id,
      page_location: landing,
      page_title: document.title,
      page_referrer: document.referrer ? new URL(document.referrer).origin : "",
    });
  }).catch(() => {});

  return () => {
    active = false;
    Object.assign(w, { [`ga-disable-${id}`]: true });
  };
}
