"""Jendela status untuk audit.py.

Dijalankan sebagai proses terpisah dan menerima satu pesan JSON per baris lewat stdin:
    {"type": "start", "units": [...], "benchmark": "..."}
    {"type": "unit", "name": "0201", "state": "cek", "mac": "...", "battery": "...", "diffs": [...], "note": "..."}
    {"type": "done", "seconds": 146}
Jendela tetap terbuka setelah audit selesai sampai ditutup pengguna.
"""
import json
import queue
import sys
import threading
import tkinter as tk
from tkinter import ttk

# state -> (label, warna latar, warna teks)
STATES = {
    "mencari": ("Mencari device", "#ffffff", "#667085"),
    "tekan": ("KLIK TAHAN!", "#fde68a", "#7a4b00"),
    "antre": ("Ditemukan, antre", "#eef2f7", "#344054"),
    "cek": ("Sedang dicek", "#dbeafe", "#1849a9"),
    "sama": ("SAMA", "#dcfae6", "#05603a"),
    "beda": ("BEDA", "#fee4e2", "#912018"),
    "gagal": ("GAGAL", "#e4e7ec", "#912018"),
}
FINISHED = ("sama", "beda", "gagal")


class StatusWindow:
    def __init__(self, root):
        self.root = root
        self.units = {}  # nama -> data terakhir
        self.opening = False
        root.title("Audit MK Button")
        root.geometry("820x620")
        root.minsize(640, 480)
        style = ttk.Style(root)
        style.theme_use("clam")  # tema bawaan Windows mengabaikan warna baris
        style.configure("Treeview", rowheight=26, font=("Segoe UI", 10))
        style.configure("Treeview.Heading", font=("Segoe UI", 10, "bold"))
        style.configure("Horizontal.TProgressbar", background="#1f6feb", troughcolor="#e4e7ec")

        top = tk.Frame(root, padx=14, pady=10)
        top.pack(fill="x")
        self.title = tk.Label(top, text="Menyiapkan...", font=("Segoe UI", 13, "bold"), anchor="w")
        self.title.pack(fill="x")
        chips = tk.Frame(top)
        chips.pack(fill="x", pady=(8, 8))
        self.chips = {}
        for state, (label, background, color) in STATES.items():
            chip = tk.Label(chips, font=("Segoe UI", 9, "bold"), bg=background, fg=color, padx=8, pady=3)
            chip.pack(side="left", padx=(0, 6))
            self.chips[state] = chip
        self.progress = ttk.Progressbar(top, mode="determinate")
        self.progress.pack(fill="x")

        self.banner = tk.Label(root, font=("Segoe UI", 15, "bold"), bg="#fde68a", fg="#7a4b00", pady=10, wraplength=780)

        self.details = tk.Text(root, height=7, font=("Consolas", 10), padx=10, pady=8, relief="flat", bg="#f4f6f8")
        self.details.pack(side="bottom", fill="x")

        middle = tk.Frame(root, padx=14)
        middle.pack(fill="both", expand=True, pady=(4, 8))
        self.middle = middle
        columns = (("name", "Unit", 70), ("status", "Status", 140), ("mac", "MAC address", 150),
                   ("battery", "Baterai", 120), ("note", "Keterangan", 260))
        self.table = ttk.Treeview(middle, columns=[c[0] for c in columns], show="headings", selectmode="browse")
        for key, label, width in columns:
            self.table.heading(key, text=label)
            self.table.column(key, width=width, stretch=key == "note")
        for state, (_, background, color) in STATES.items():
            self.table.tag_configure(state, background=background, foreground=color)
        scroll = ttk.Scrollbar(middle, command=self.table.yview)
        self.table.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        self.table.pack(fill="both", expand=True)
        self.table.bind("<<TreeviewSelect>>", lambda _: self.show_details())
        self.show_details()

    def handle(self, message):
        kind = message["type"]
        if kind == "start":
            self.title.config(text=f"Memeriksa {len(message['units'])} unit — acuan: {message['benchmark']}")
            for name in message["units"]:
                self.units[name] = {"state": "mencari"}
                self.table.insert("", "end", iid=name)
                self.draw(name)
            # Muncul di depan saat dibuka, lalu boleh tertutup jendela lain.
            self.opening = True
            self.root.lift()
            self.root.after(3000, self.settle)
        elif kind == "unit":
            name = message["name"]
            previous = self.units[name]["state"]
            self.units[name].update(message)
            self.draw(name)
            if message["state"] == "tekan" and previous != "tekan":
                self.root.bell()
                self.root.deiconify()
                self.root.lift()
        elif kind == "done":
            self.finish(f"Selesai dalam {message['seconds']} detik")
        self.summarize()

    def settle(self):
        self.opening = False
        self.summarize()

    def draw(self, name):
        unit = self.units[name]
        state = unit["state"]
        note = unit.get("note", "")
        if state == "beda":
            note = f"{len(unit['diffs'])} setting berbeda (klik untuk rincian)"
        self.table.item(name, tags=(state,), values=(
            name, STATES[state][0], unit.get("mac", ""), unit.get("battery", ""), note))
        if self.table.selection() == (name,):
            self.show_details()

    def summarize(self):
        counts = {state: 0 for state in STATES}
        for unit in self.units.values():
            counts[unit["state"]] += 1
        for state, chip in self.chips.items():
            chip.config(text=f"{STATES[state][0].rstrip('!')}: {counts[state]}")
        self.progress.config(maximum=max(len(self.units), 1), value=sum(counts[s] for s in FINISHED))

        press = [name for name, unit in self.units.items() if unit["state"] == "tekan"]
        if press:
            self.banner.config(text=f"Klik tahan (long press) unit: {', '.join(press)}")
            self.banner.pack(fill="x", before=self.middle)
        else:
            self.banner.pack_forget()
        # Di depan jendela lain hanya saat baru dibuka atau ada yang perlu ditekan.
        self.root.attributes("-topmost", self.opening or bool(press))

    def show_details(self):
        selected = self.table.selection()
        if not selected:
            text = "Klik satu unit untuk melihat rinciannya."
        else:
            unit = self.units[selected[0]]
            if unit["state"] == "beda":
                text = "\n".join([f"{selected[0]} berbeda dari acuan:", *(f"  {line}" for line in unit["diffs"])])
            elif unit["state"] == "sama":
                text = f"{selected[0]}: semua setting yang aktif sama dengan acuan."
            else:
                text = f"{selected[0]}: {STATES[unit['state']][0]} {unit.get('note', '')}"
        self.details.config(state="normal")
        self.details.delete("1.0", "end")
        self.details.insert("1.0", text)
        self.details.config(state="disabled")

    def finish(self, text):
        counts = [sum(u["state"] == s for u in self.units.values()) for s in FINISHED]
        self.title.config(text=f"{text} — SAMA {counts[0]}, BEDA {counts[1]}, GAGAL {counts[2]}")
        self.done = True
        different = [name for name, unit in self.units.items() if unit["state"] == "beda"]
        if different:
            self.table.selection_set(different[0])
            self.table.see(different[0])
        self.root.bell()


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    try:  # teks tajam di layar Windows dengan skala >100%
        import ctypes

        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except (AttributeError, OSError):
        pass
    root = tk.Tk()
    window = StatusWindow(root)
    window.done = False
    messages = queue.Queue()

    def read():
        for line in sys.stdin:
            messages.put(json.loads(line))
        messages.put(None)

    def poll():
        while not messages.empty():
            message = messages.get()
            if message is None:
                if not window.done:
                    window.finish("Audit berhenti sebelum selesai")
                return
            window.handle(message)
        root.after(200, poll)

    threading.Thread(target=read, daemon=True).start()
    poll()
    root.mainloop()


if __name__ == "__main__":
    main()
