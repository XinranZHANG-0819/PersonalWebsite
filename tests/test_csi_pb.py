import unittest,sys
from pathlib import Path
from datetime import date,timedelta
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from research_feed import computed_tail,N
from csi_pb import aggregate

class IndexPB(unittest.TestCase):
    def test_whole_market(self):
        rows={}
        for k,p,m in [('sh000985',1,10),('a',2,120),('b',1,50),('c',-2,10)]:
            r=['']*47
            r[3],r[30],r[45],r[46]='4817.30','20261225160000',str(m),str(p)
            rows[k]=r
        def calc():return aggregate(['a','b','c'],rows,'2026-12-25','2026-12-24')
        self.assertEqual(calc()['pb'],round(180/105,3))
        rows['b'][30]='20261224150000'
        self.assertRaises(ValueError,calc)
        del rows['b']
        self.assertRaises(ValueError,calc)
    def test_github_snapshot(self):
        import csi_pb, json
        from research_feed import ROOT
        book=csi_pb.read()
        day='2026-12-25'
        self.assertEqual(book[day]['pb'],1.522)
        window=json.loads((ROOT/'pb-window.json').read_text())['wide']
        if window[-1][0]=='2026-12-24':
            _,ranks=computed_tail(window,{day},day,{day:4817.30},book)
            self.assertEqual(ranks,[[day,20.44]])
            print('000985 GitHub snapshot replay',day,book[day]['pb'],ranks[-1][1])
    def test_window(self):
        d='2026-12-25'
        w=[[(date.fromisoformat(d)-timedelta(days=N-i)).isoformat(),1.52 if i<=297 else 1.55] for i in range(N)]
        r=dict(close=4817.30,count=5210,pb=1.522,cap=1070698.33,equity=703644.51824)
        def run():return computed_tail(w,{d},d,{d:4817.30},{d:r})
        self.assertEqual(run()[1],[[d,20.44]])
        self.assertEqual(len(run()[0]),N)
        r['close']=4888
        self.assertRaises(ValueError,run)
        r['close']=4817.3
        r['pb']=1.525
        self.assertRaises(ValueError,run)
        self.assertRaises(KeyError,computed_tail,w,{d},d,{d:4817.3},{})
if __name__=='__main__':unittest.main()
