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
    def test_close_recovery(self):
        from unittest.mock import patch
        from research_feed import update_wide
        a,b='2026-12-28','2026-12-29'
        days={a,b}
        closes={a:4805.08,b:4825.99}
        r=dict(close=4825.99,count=5210,pb=1.524,cap=1524,equity=1000)
        w=[[(date(2026,12,26)-timedelta(days=N-i)).isoformat(),1.52 if i<290 else 1.55] for i in range(N)]
        windows={'wide':w}
        data={'wide':[['2026-12-25',20.44]]}
        with patch('csi_pb.read',return_value={b:r}), patch('research_feed.public_table',side_effect=TimeoutError) as source, patch('research_feed.lx',side_effect=AssertionError) as api:
            update_wide(windows,data,days,{},closes)
            self.assertEqual(data['wide'][-1][0],'2026-12-25')
            source.assert_not_called()
            api.assert_not_called()
            update_wide(windows,data,days,{a:1.52},closes)
            self.assertEqual(data['wide'][1],[a,19.89])
            self.assertEqual(data['wideComputed'],{b:1.524})
            self.assertEqual(len(windows['wide']),N)
            update_wide(windows,data,days,{},closes)
            self.assertEqual(len(data['wide']),3)
            source.assert_not_called()
            api.assert_not_called()
    def test_morning_recovers_missing_archive(self):
        from unittest.mock import patch
        from research_feed import update_wide
        day='2026-12-29'
        w=[[str(date(2026,12,29)-timedelta(days=N-j)),1.52] for j in range(N)]
        row=dict(close=4825.99,count=5210,pb=1.522,cap=1072030.12,equity=704219.916004)
        windows={'wide':w}
        data={'wide':[['2026-12-28',100]]}
        with patch('csi_pb.read',return_value={}), patch('csi_pb.collect',side_effect=[TimeoutError(),{day:row}]) as collect, patch('research_feed.urlopen',side_effect=AssertionError) as web:
            update_wide(windows,data,{day},{},{day:4825.99})
            self.assertEqual(len(data['wide']),1)
            update_wide(windows,data,{day},{},{day:4825.99})
            self.assertEqual(data['wideComputed'][day],1.522)
            self.assertEqual(collect.call_count,2)
            web.assert_not_called()

    def test_replay_archived_close_offline(self):
        import json,csi_pb
        from research_feed import ROOT,update_wide
        from unittest.mock import patch
        # Replay the archived 2026-12-29 close against the original prior window.
        day='2026-12-29'
        row=csi_pb.read()[day]
        self.assertEqual(row['count'],5210)
        self.assertEqual(round(row['cap']/row['equity'],3),1.522)
        w=json.loads((ROOT/'pb-window.json').read_text())['wide']
        if w[-1][0]!='2026-12-28':
            # Once the live window has rolled, replay the saved distribution.
            if 'priorSorted' not in row:
                self.assertEqual(row['comparison']['computedRank'],20.58)
                return
            self.assertEqual(len(row['priorSorted']),N-1)
            w=[[str(date(2026,12,29)-timedelta(days=N-j)),v] for j,v in enumerate([0]+row['priorSorted'])]
        data={'wide':[['2026-12-28',19.89]]}
        windows={'wide':w}
        with patch('research_feed.urlopen',side_effect=AssertionError),patch('csi_pb.collect',side_effect=AssertionError):
            update_wide(windows,data,{day},{},{day:4825.99})
        self.assertEqual(data['wideComputed'][day],1.522)
        self.assertEqual(data['wide'][-1],[day,20.58])
        self.assertEqual(len(windows['wide']),N)

if __name__=='__main__':unittest.main()
