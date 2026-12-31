# Stands in for a game: one window over the whole screen.
import tkinter
w = tkinter.Tk(); w.title('Test Game'); w.attributes('-fullscreen', True); w.configure(bg='#1d5b46')
c = tkinter.Canvas(w, bg='#1d5b46', highlightthickness=0); c.pack(fill='both', expand=True)
for i in range(14): c.create_oval(120 * i, 300 + (i * 97) % 400, 120 * i + 90, 390 + (i * 97) % 400, fill='#e8c15a', width=0)
c.create_text(500, 160, text='A game is running', fill='white', font=('Segoe UI', 48, 'bold'))
w.mainloop()
