// Made-up sample data for the draw screen prototypes. Check it with: node check.cjs
// courts[i] is court i+1: [[pair], [pair]]. subs are numbered in list order.
window.CLUB = {
  night: 'Wednesday 30 December', me: 'Sam', capacity: 32,
  sessions: [
    {
      id: '7',
      name: '7pm',
      times: ['7:00','7:15','7:30','7:45'],
      joined: ['Aroha','Priya','Mateo','Grace','Hemi','Mei','Oliver','Fetu','Nadia','Tomas','Ruby','Arjun','Chloe','Wiremu','Pip R','Lachlan','Sina','Pip N','Daniel','Keira','Ravi','Isla','Marcus','Ana','Ben','Jiwoo','Leilani','Sam'],
      multi: ['Tane','Sofia','Kenji'],
      guests: [],
      rounds: [
        { // 7:00
          courts: [
            [['Ruby','Leilani'],['Keira','Arjun']],
            [['Kenji','Pip N'],['Sina','Tane']],
            [['Marcus','Pip R'],['Jiwoo','Tomas']],
            [['Aroha','Priya'],['Lachlan','Fetu']],
            [['Oliver','Sam'],['Hemi','Wiremu']],
            [['Daniel','Mateo'],['Ben','Chloe']]
          ],
          subs: ['Ana','Sofia','Mei','Nadia','Isla','Grace','Ravi']
        },
        { // 7:15
          courts: [
            [['Leilani','Pip R'],['Ruby','Hemi']],
            [['Grace','Sam'],['Oliver','Kenji']],
            [['Ana','Mateo'],['Sofia','Lachlan']],
            [['Ben','Aroha'],['Wiremu','Arjun']],
            [['Chloe','Mei'],['Jiwoo','Isla']],
            [['Ravi','Sina'],['Keira','Nadia']]
          ],
          subs: ['Tomas','Fetu','Daniel','Pip N','Tane','Marcus','Priya']
        },
        { // 7:30
          courts: [
            [['Mei','Oliver'],['Tane','Ana']],
            [['Nadia','Tomas'],['Sofia','Isla']],
            [['Arjun','Hemi'],['Chloe','Mateo']],
            [['Kenji','Ravi'],['Fetu','Marcus']],
            [['Aroha','Sina'],['Pip R','Jiwoo']],
            [['Daniel','Priya'],['Grace','Pip N']]
          ],
          subs: ['Lachlan','Ruby','Sam','Ben','Wiremu','Leilani','Keira']
        },
        { // 7:45
          courts: [
            [['Grace','Sofia'],['Ravi','Aroha']],
            [['Ruby','Mei'],['Kenji','Tomas']],
            [['Nadia','Ben'],['Sam','Fetu']],
            [['Lachlan','Chloe'],['Leilani','Wiremu']],
            [['Marcus','Keira'],['Ana','Pip N']],
            [['Tane','Priya'],['Daniel','Isla']]
          ],
          subs: ['Sina','Oliver','Arjun','Pip R','Jiwoo','Mateo','Hemi']
        }
      ]
    },
    {
      id: '8',
      name: '8pm',
      times: ['8:00','8:15','8:30','8:45'],
      joined: ['Hannah','Noah','Manaia','Elena','Josh','Amara','Liam','Zara','Rangi','Vivian','Caleb','Tane','Sofia','Kenji'],
      multi: ['Pip N','Daniel','Keira','Ravi','Isla','Marcus','Ana','Ben','Jiwoo','Leilani'],
      guests: ['Bianca','Felix','Harriet','Ioane','Meera','Patrick'],
      rounds: [
        { // 8:00
          courts: [
            [['Vivian','Bianca'],['Ravi','Keira']],
            [['Jiwoo','Kenji'],['Josh','Hannah']],
            [['Ioane','Isla'],['Daniel','Meera']],
            [['Elena','Ana'],['Pip N','Amara']],
            [['Leilani','Caleb'],['Tane','Zara']],
            [['Patrick','Marcus'],['Rangi','Liam']]
          ],
          subs: ['Sofia','Harriet','Manaia','Felix','Noah','Ben']
        },
        { // 8:15
          courts: [
            [['Marcus','Sofia'],['Harriet','Josh']],
            [['Zara','Caleb'],['Ana','Liam']],
            [['Ravi','Daniel'],['Rangi','Patrick']],
            [['Manaia','Felix'],['Jiwoo','Keira']],
            [['Ioane','Meera'],['Kenji','Vivian']],
            [['Noah','Ben'],['Pip N','Bianca']]
          ],
          subs: ['Leilani','Amara','Hannah','Tane','Isla','Elena']
        },
        { // 8:30
          courts: [
            [['Patrick','Keira'],['Tane','Marcus']],
            [['Hannah','Caleb'],['Ben','Elena']],
            [['Amara','Leilani'],['Felix','Ioane']],
            [['Pip N','Zara'],['Manaia','Rangi']],
            [['Harriet','Ravi'],['Isla','Noah']],
            [['Kenji','Bianca'],['Sofia','Ana']]
          ],
          subs: ['Meera','Vivian','Jiwoo','Josh','Daniel','Liam']
        },
        { // 8:45
          courts: [
            [['Caleb','Vivian'],['Sofia','Josh']],
            [['Isla','Elena'],['Rangi','Leilani']],
            [['Ben','Tane'],['Liam','Marcus']],
            [['Harriet','Jiwoo'],['Meera','Pip N']],
            [['Manaia','Keira'],['Hannah','Daniel']],
            [['Zara','Noah'],['Amara','Felix']]
          ],
          subs: ['Patrick','Ioane','Ravi','Bianca','Ana','Kenji']
        }
      ]
    },
    {'id':'9','name':'9pm','off':true,'message':'Stay on and play. Courts are open until 10pm.'}
  ],
  spare: ['Dylan','Freya'] // only used by the "waitlisted" prototype state
};
