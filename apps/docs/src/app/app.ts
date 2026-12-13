import { Component } from '@angular/core';
import { sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  constructor() {
    // Comes straight from libs/ngx-duckkit/src through the tsconfig path alias.
    // Open the browser console to see it run; replace with real examples later.
    sqlResource();
  }
}
