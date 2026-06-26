import { IonApp, IonContent, IonPage } from "@ionic/react";

export default function App() {
  return (
    <IonApp>
      <IonPage>
        <IonContent fullscreen className="app-shell">
          <main className="landing-shell">
            <section className="landing-panel">
              <strong>AraTalk</strong>
              <p>Base inicial do aplicativo web para transcrição e tradução de fala.</p>
            </section>
          </main>
        </IonContent>
      </IonPage>
    </IonApp>
  );
}
