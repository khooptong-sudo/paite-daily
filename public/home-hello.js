            // The greeting follows the hour on the reader's phone: Zingpha from midnight, Sunpha later in
            // the morning, Nitaklampha in the afternoon, Nitakpha in the evening until midnight.
            (() => {
              const h = new Date().getHours();
              const [pai, en] = h < 9 ? ["Zingpha", "Good morning"] : h >= 9 && h < 12 ? ["Sunpha", "Good morning"]
                : h >= 12 && h < 17 ? ["Nitaklampha", "Good afternoon"] : ["Nitakpha", "Good evening"];
              document.getElementById("chat-hello").textContent = pai + "! Na dam hia?";
              document.getElementById("chat-hello-en").textContent = en + "! How are you?";
            })();
