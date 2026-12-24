import "@livekit/components-styles";
import "./style.css";
import { createRoot } from "react-dom/client";
import { Home } from "./Home.tsx";
import { MeetingPage } from "./Meeting.tsx";
import { SummaryPage } from "./Summary.tsx";

const [, section, id, sub] = location.pathname.split("/");
createRoot(document.getElementById("root")!).render(
  section === "m" && id ? (sub === "summary" ? <SummaryPage id={id} /> : <MeetingPage id={id} />) : <Home />,
);
