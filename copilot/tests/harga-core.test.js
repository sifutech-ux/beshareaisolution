'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const math = require('../../penasihat/harga-core.js');

test('increments and decrements RM in integer sen, preserving currency and grouping', () => {
  assert.equal(math.change('24.00','3',false),'27.00');
  assert.equal(math.change('27.30','3',false),'30.30');
  assert.equal(math.change('80.75','0.25',false),'81.00');
  assert.equal(math.change('RM 1,000.25','1.50',true),'RM 998.75');
  assert.equal(math.change('3.00','3',true),'0.00');
});
test('blank, garbled, negative and out-of-bounds prices are never inferred', () => {
  for (const v of ['', '35 39', '3.001', '33,0O', '-3', '9999999.99']) assert.equal(math.change(v,'3',false),null);
  assert.equal(math.change('1.00','3',true),null);
  assert.equal(math.change('1.00','0',false),null);
});
test('detects ruled rows without turning empty cells or vertical lines into prices', () => {
  const width=64,height=64,data=new Uint8ClampedArray(width*height*4).fill(255);
  const dot=(x,y)=>{const n=(y*width+x)*4;data[n]=data[n+1]=data[n+2]=0;};
  for (const y of [1,21,41,61]) for(let x=0;x<width;x++) dot(x,y);
  for(let y=1;y<=61;y++) {dot(0,y);dot(63,y);}
  for(const y of [9,10,49,50]) for(let x=31;x<49;x++) dot(x,y);
  const rows=math.grid({width,height,data});
  assert.deepEqual(rows.map(r=>r.blank),[false,true,false]);
  assert.equal(rows[0].top,2);assert.equal(rows[0].bottom,21);
  assert.equal(rows[0].left,31);assert.equal(rows[0].right,49);
});
test('unruled input cannot produce proposed rows', () => {
  assert.deepEqual(math.grid({width:32,height:60,data:new Uint8ClampedArray(32*60*4).fill(255)}),[]);
});
